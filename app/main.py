from __future__ import annotations

import json
import os
import re
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Query
from fastapi import HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse


WEB_DIR = Path(__file__).resolve().parent / "web"


@dataclass(frozen=True)
class CmdResult:
    ok: bool
    cmd: list[str]
    exit_code: int | None
    duration_ms: int
    stdout: str
    stderr: str
    error: str | None


def _run_cmd(cmd: list[str], timeout_s: float = 3.0, *, strip_output: bool = True) -> CmdResult:
    start = time.perf_counter()
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
        )
        duration_ms = int((time.perf_counter() - start) * 1000)
        stdout = proc.stdout or ""
        stderr = proc.stderr or ""
        if strip_output:
            stdout = stdout.strip()
            stderr = stderr.strip()
        return CmdResult(
            ok=proc.returncode == 0,
            cmd=cmd,
            exit_code=proc.returncode,
            duration_ms=duration_ms,
            stdout=stdout,
            stderr=stderr,
            error=None,
        )
    except FileNotFoundError as e:
        duration_ms = int((time.perf_counter() - start) * 1000)
        return CmdResult(
            ok=False,
            cmd=cmd,
            exit_code=None,
            duration_ms=duration_ms,
            stdout="",
            stderr="",
            error=str(e),
        )
    except subprocess.TimeoutExpired:
        duration_ms = int((time.perf_counter() - start) * 1000)
        return CmdResult(
            ok=False,
            cmd=cmd,
            exit_code=None,
            duration_ms=duration_ms,
            stdout="",
            stderr="",
            error=f"timeout after {timeout_s}s",
        )


def _try_parse_json(text: str) -> Any:
    try:
        return json.loads(text)
    except Exception:
        return None


def _try_parse_json_lines(text: str) -> list[Any] | None:
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    if not lines:
        return []
    parsed: list[Any] = []
    for ln in lines:
        try:
            parsed.append(json.loads(ln))
        except Exception:
            return None
    return parsed


def _parse_bytes(text: str) -> int | None:
    s = (text or "").strip()
    if not s:
        return None
    s = s.replace(",", "")
    units = {
        "b": 1,
        "kb": 1000,
        "kib": 1024,
        "mb": 1000**2,
        "mib": 1024**2,
        "gb": 1000**3,
        "gib": 1024**3,
        "tb": 1000**4,
        "tib": 1024**4,
    }

    num = ""
    unit = ""
    for ch in s:
        if ch.isdigit() or ch == ".":
            num += ch
        elif ch.isspace():
            continue
        else:
            unit += ch
    if not num:
        return None
    try:
        value = float(num)
    except Exception:
        return None
    u = (unit or "b").strip().lower()
    if u not in units:
        return None
    return int(value * units[u])


def _parse_mem_usage_field(text: str) -> tuple[int | None, int | None]:
    # e.g. "12.34MiB / 1.944GiB"
    s = (text or "").strip()
    if not s:
        return (None, None)
    if "/" not in s:
        return (_parse_bytes(s), None)
    left, right = s.split("/", 1)
    return (_parse_bytes(left.strip()), _parse_bytes(right.strip()))


def _try_parse_percent(text: str) -> float | None:
    s = (text or "").strip()
    if not s:
        return None
    if s.endswith("%"):
        s = s[:-1].strip()
    try:
        return float(s)
    except Exception:
        return None


def _human_gib(num_bytes: int | None) -> str:
    if num_bytes is None:
        return ""
    return f"{num_bytes / 1024 / 1024 / 1024:.2f}GiB"


def _result_payload(res: CmdResult, parsed: Any = None) -> dict[str, Any]:
    return {
        "ok": res.ok,
        "cmd": res.cmd,
        "exit_code": res.exit_code,
        "duration_ms": res.duration_ms,
        "stdout": res.stdout,
        "stderr": res.stderr,
        "error": res.error,
        "parsed": parsed,
    }


app = FastAPI(title="Colima Status", version="0.1.0")
app.mount("/web", StaticFiles(directory=WEB_DIR), name="web")

_CONTAINER_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$")


def _validate_container_name(container: str) -> str:
    c = (container or "").strip()
    if not c:
        raise HTTPException(status_code=400, detail="container is required")
    if not _CONTAINER_RE.match(c):
        raise HTTPException(status_code=400, detail="invalid container name/id")
    return c


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"ok": "true"}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


@app.get("/api/summary")
def summary(
    profile: str = Query(default="default"),
    docker_all: bool = Query(default=False),
) -> JSONResponse:
    colima_status = _run_cmd(
        ["colima", "status", profile, "--json", "--extended"],
        timeout_s=3.5,
    )
    colima_list = _run_cmd(["colima", "list", "--json"], timeout_s=3.5)

    docker_ps_cmd = ["docker", "ps", "--format", "{{json .}}"]
    if docker_all:
        docker_ps_cmd.insert(2, "-a")
    docker_ps = _run_cmd(docker_ps_cmd, timeout_s=3.5)

    docker_info = _run_cmd(["docker", "info", "--format", "{{json .}}"], timeout_s=3.5)
    docker_stats = _run_cmd(
        ["docker", "stats", "--no-stream", "--format", "{{json .}}"],
        timeout_s=3.5,
    )

    docker_info_parsed = _try_parse_json(docker_info.stdout)
    docker_stats_parsed = _try_parse_json_lines(docker_stats.stdout)

    mem_total = None
    ncpu = None
    if isinstance(docker_info_parsed, dict):
        mem_total = docker_info_parsed.get("MemTotal")
        ncpu = docker_info_parsed.get("NCPU")

    mem_used = 0
    cpu_pct_sum = 0.0
    container_count = 0
    if isinstance(docker_stats_parsed, list):
        for row in docker_stats_parsed:
            if not isinstance(row, dict):
                continue
            container_count += 1
            cpu = _try_parse_percent(str(row.get("CPUPerc", "")))
            if cpu is not None:
                cpu_pct_sum += cpu
            used, _limit = _parse_mem_usage_field(str(row.get("MemUsage", "")))
            if used is not None:
                mem_used += used

    mem_used_pct = None
    if isinstance(mem_total, (int, float)) and mem_total:
        mem_used_pct = round((mem_used / float(mem_total)) * 100.0, 2)

    resources = {
        "container_count": container_count,
        "cpu_pct_sum": round(cpu_pct_sum, 2),
        "ncpu": ncpu,
        "mem_total_bytes": mem_total,
        "mem_used_bytes": mem_used if container_count else 0,
        "mem_used_pct": mem_used_pct,
        "mem_total_human": _human_gib(int(mem_total)) if isinstance(mem_total, (int, float)) else "",
        "mem_used_human": _human_gib(mem_used),
    }

    return JSONResponse(
        {
            "profile": profile,
            "colima": {
                "status": _result_payload(colima_status, _try_parse_json(colima_status.stdout)),
                "list": _result_payload(colima_list, _try_parse_json(colima_list.stdout)),
            },
            "docker": {
                "ps": _result_payload(docker_ps, _try_parse_json_lines(docker_ps.stdout)),
                "info": _result_payload(docker_info, docker_info_parsed),
                "stats": _result_payload(docker_stats, docker_stats_parsed),
                "resources": resources,
            },
        }
    )


@app.get("/api/colima/status")
def colima_status(
    profile: str = Query(default="default"),
    extended: bool = Query(default=True),
) -> JSONResponse:
    cmd = ["colima", "status", profile, "--json"]
    if extended:
        cmd.append("--extended")
    res = _run_cmd(cmd, timeout_s=3.5)
    return JSONResponse(_result_payload(res, _try_parse_json(res.stdout)))


@app.get("/api/colima/list")
def colima_list() -> JSONResponse:
    res = _run_cmd(["colima", "list", "--json"], timeout_s=3.5)
    return JSONResponse(_result_payload(res, _try_parse_json(res.stdout)))


@app.get("/api/docker/ps")
def docker_ps(all: bool = Query(default=False)) -> JSONResponse:
    cmd = ["docker", "ps", "--format", "{{json .}}"]
    if all:
        cmd.insert(2, "-a")
    res = _run_cmd(cmd, timeout_s=3.5)
    return JSONResponse(_result_payload(res, _try_parse_json_lines(res.stdout)))


@app.get("/api/docker/info")
def docker_info() -> JSONResponse:
    res = _run_cmd(["docker", "info", "--format", "{{json .}}"], timeout_s=3.5)
    return JSONResponse(_result_payload(res, _try_parse_json(res.stdout)))


@app.get("/api/docker/stats")
def docker_stats() -> JSONResponse:
    res = _run_cmd(["docker", "stats", "--no-stream", "--format", "{{json .}}"], timeout_s=3.5)
    return JSONResponse(_result_payload(res, _try_parse_json_lines(res.stdout)))


@app.get("/api/docker/logs")
def docker_logs(
    container: str = Query(...),
    tail: int = Query(default=200, ge=1, le=5000),
    timestamps: bool = Query(default=True),
) -> JSONResponse:
    name = _validate_container_name(container)
    cmd = ["docker", "logs", "--tail", str(tail)]
    if timestamps:
        cmd.append("--timestamps")
    cmd.append(name)
    res = _run_cmd(cmd, timeout_s=6.0, strip_output=False)
    return JSONResponse(_result_payload(res, res.stdout))


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "9998"))
    uvicorn.run("app.main:app", host="0.0.0.0", port=port, reload=True)
