const statusGrid = document.getElementById("statusGrid");
const refreshButton = document.getElementById("refreshButton");
const profileInput = document.getElementById("profile");
const allCheckbox = document.getElementById("all");
const filterInput = document.getElementById("filter");
const containerMeta = document.getElementById("containerMeta");
const containersWrap = document.getElementById("containersWrap");
const logMeta = document.getElementById("logMeta");
const logContent = document.getElementById("logContent");
const logTailInput = document.getElementById("logTail");
const logTimestampsInput = document.getElementById("logTimestamps");
const logRefreshButton = document.getElementById("logRefresh");

let lastPayload = null;
let sortKey = null;
let sortDir = "asc"; // asc | desc
let selectedContainer = null;

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function fmtMs(ms) {
  if (ms == null) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function safe(obj, path, fallback = "") {
  try {
    return path.split(".").reduce((acc, k) => (acc == null ? acc : acc[k]), obj) ?? fallback;
  } catch {
    return fallback;
  }
}

function pickBadge(result) {
  if (!result) return { cls: "status-warn", label: "N/A" };
  if (result.ok) return { cls: "status-ok", label: "OK" };
  return { cls: "status-error", label: "ERROR" };
}

function matchesFilter(row, needle) {
  if (!needle) return true;
  const fields = [
    row?.Names,
    row?.Image,
    row?.Status,
    row?.Ports,
    row?.Command,
    row?.ID,
  ];
  return fields
    .filter((v) => v != null)
    .some((v) => String(v).toLowerCase().includes(needle));
}

function compareValues(a, b) {
  const av = a == null ? "" : String(a);
  const bv = b == null ? "" : String(b);
  return av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
}

function sortRows(rows) {
  if (!sortKey) return rows;
  const copy = rows.slice();
  copy.sort((ra, rb) => {
    const cmp = compareValues(ra?.[sortKey], rb?.[sortKey]);
    return sortDir === "desc" ? -cmp : cmp;
  });
  return copy;
}

function cardTemplate({ key, title, subtitle, badge }) {
  return `
    <article class="result-card" data-key="${escapeHtml(key)}">
      <h3 class="result-name">${escapeHtml(title)}</h3>
      <p class="result-code">${escapeHtml(subtitle || "")}</p>
      <span class="status-badge ${escapeHtml(badge.cls)}">${escapeHtml(badge.label)}</span>
      <p class="result-summary">요약 카드</p>
    </article>
  `;
}

function renderCards(payload) {
  const colimaStatus = payload?.colima?.status ?? {};
  const dockerInfo = payload?.docker?.info ?? {};
  const dockerStats = payload?.docker?.stats ?? {};
  const dockerPs = payload?.docker?.ps ?? {};
  const dockerResources = payload?.docker?.resources ?? {};

  const colimaParsed = colimaStatus.parsed || {};
  const colimaSubtitle = [
    safe(colimaParsed, "status") || safe(colimaParsed, "Status"),
    safe(colimaParsed, "runtime"),
    safe(colimaParsed, "arch") || safe(colimaParsed, "archType"),
  ]
    .filter(Boolean)
    .join(" · ");

  const dockerParsed = dockerInfo.parsed || {};
  const dockerSubtitle = [
    safe(dockerParsed, "ServerVersion"),
    safe(dockerParsed, "OperatingSystem"),
  ]
    .filter(Boolean)
    .join(" · ");

  const containerCount = Array.isArray(dockerPs.parsed) ? dockerPs.parsed.length : null;
  const containersSubtitle =
    containerCount == null ? "파싱 실패" : `${containerCount}개 컨테이너`;

  const memUsed = dockerResources.mem_used_human || "";
  const memTotal = dockerResources.mem_total_human || "";
  const memPct = dockerResources.mem_used_pct;
  const memPart =
    memUsed && memTotal
      ? `Mem ${memUsed} / ${memTotal}${typeof memPct === "number" ? ` (${memPct}%)` : ""}`
      : (memUsed ? `Mem ${memUsed}` : "");

  const cpuSum = typeof dockerResources.cpu_pct_sum === "number" ? dockerResources.cpu_pct_sum : null;
  const ncpu = dockerResources.ncpu;
  const cpuPart =
    cpuSum != null
      ? `CPU ${cpuSum}%${ncpu != null ? ` / ${ncpu} cores` : ""}`
      : "";

  const resourcesSubtitle = [memPart, cpuPart].filter(Boolean).join(" · ");

  const cards = [
    {
      key: "colima.status",
      title: "Colima Status",
      subtitle: colimaSubtitle || (colimaStatus.error ? colimaStatus.error : ""),
      badge: pickBadge(colimaStatus),
    },
    {
      key: "docker.info",
      title: "Docker Info",
      subtitle: dockerSubtitle || (dockerInfo.error ? dockerInfo.error : ""),
      badge: pickBadge(dockerInfo),
    },
    {
      key: "docker.resources",
      title: "Docker Resources",
      subtitle: resourcesSubtitle || "docker stats 기반 요약",
      badge: pickBadge(dockerStats),
    },
    {
      key: "docker.ps",
      title: "Docker PS",
      subtitle: containersSubtitle || (dockerPs.error ? dockerPs.error : ""),
      badge: pickBadge(dockerPs),
    },
  ];

  statusGrid.innerHTML = cards.map(cardTemplate).join("");
}

function renderContainers(payload) {
  const dockerPs = payload?.docker?.ps ?? {};
  const rows = dockerPs.parsed;

  const cmd = (dockerPs.cmd || []).join(" ");
  const rawNeedle = (filterInput?.value || "").trim();
  const needle = rawNeedle.toLowerCase();

  if (!dockerPs.ok) {
    containerMeta.textContent = `${dockerPs.ok ? "OK" : "ERROR"} · ${fmtMs(dockerPs.duration_ms)} · ${cmd}`;
    const err = dockerPs.error || dockerPs.stderr || "docker ps 실행에 실패했습니다.";
    containersWrap.innerHTML = `<div class="empty">${escapeHtml(err)}</div>`;
    return;
  }

  if (!Array.isArray(rows)) {
    containerMeta.textContent = `${dockerPs.ok ? "OK" : "ERROR"} · ${fmtMs(dockerPs.duration_ms)} · ${cmd}`;
    containersWrap.innerHTML = `<div class="empty">컨테이너 목록을 파싱하지 못했습니다.</div>`;
    return;
  }

  const filtered = rows.filter((row) => matchesFilter(row, needle));
  const sorted = sortRows(filtered);
  const totalCount = rows.length;
  const shownCount = sorted.length;

  containerMeta.textContent = `${dockerPs.ok ? "OK" : "ERROR"} · ${shownCount}/${totalCount}개 · ${fmtMs(
    dockerPs.duration_ms
  )} · ${cmd}${rawNeedle ? ` · filter="${rawNeedle}"` : ""}`;

  if (totalCount === 0) {
    containersWrap.innerHTML = `<div class="empty">표시할 컨테이너가 없습니다.</div>`;
    return;
  }

  if (shownCount === 0) {
    containersWrap.innerHTML = `<div class="empty">검색 결과가 없습니다.</div>`;
    return;
  }

  const cols = [
    { key: "ID", label: "ID", mono: true },
    { key: "Image", label: "Image" },
    { key: "Names", label: "Name" },
    { key: "Status", label: "Status" },
    { key: "RunningFor", label: "Uptime" },
    { key: "Ports", label: "Ports" },
  ];

  const thead = cols
    .map((c) => {
      const isActive = sortKey === c.key;
      const arrow = isActive ? (sortDir === "asc" ? " ▲" : " ▼") : "";
      return `<th data-sort="${escapeHtml(c.key)}" class="th-sort">${escapeHtml(c.label)}${arrow}</th>`;
    })
    .join("");

  const tbody = sorted
    .map((row) => {
      const containerKey = row?.Names || row?.ID || "";
      const trCls = selectedContainer && containerKey === selectedContainer ? "row-selected" : "";
      const tds = cols
        .map((c) => {
          const v = row?.[c.key] ?? "";
          const cls = c.mono ? "mono" : "";
          return `<td class="${cls}">${escapeHtml(v)}</td>`;
        })
        .join("");
      return `<tr class="${trCls}" data-container="${escapeHtml(containerKey)}">${tds}</tr>`;
    })
    .join("");

  containersWrap.innerHTML = `
    <table class="data-table">
      <thead><tr>${thead}</tr></thead>
      <tbody>${tbody}</tbody>
    </table>
  `;

  Array.from(containersWrap.querySelectorAll("th[data-sort]")).forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (!key) return;
      if (sortKey === key) {
        sortDir = sortDir === "asc" ? "desc" : "asc";
      } else {
        sortKey = key;
        sortDir = "asc";
      }
      if (!lastPayload) return;
      renderContainers(lastPayload);
    });
  });

  Array.from(containersWrap.querySelectorAll("tbody tr[data-container]")).forEach((tr) => {
    tr.addEventListener("click", async () => {
      const container = tr.dataset.container;
      if (!container) return;
      selectedContainer = container;
      if (lastPayload) renderContainers(lastPayload);
      try {
        await loadLogs(container);
      } catch (err) {
        logMeta.textContent = "불러오지 못했습니다.";
        logContent.textContent = err?.message || String(err);
      }
    });
  });
}

async function loadLogs(container) {
  if (!container) return;
  const tail = parseInt(logTailInput?.value || "200", 10);
  const timestamps = !!logTimestampsInput?.checked;
  const tailValue = Number.isFinite(tail) ? Math.min(Math.max(tail, 1), 5000) : 200;

  const url =
    `/api/docker/logs?container=${encodeURIComponent(container)}` +
    `&tail=${tailValue}` +
    `&timestamps=${timestamps ? "true" : "false"}`;

  logMeta.textContent = `불러오는 중... (${container})`;
  logContent.textContent = "불러오는 중...";

  const resp = await fetch(url);
  const payload = await resp.json();

  const cmd = (payload.cmd || []).join(" ");
  logMeta.textContent = `${payload.ok ? "OK" : "ERROR"} · ${fmtMs(payload.duration_ms)} · ${container} · ${cmd}`;
  if (payload.ok) {
    logContent.textContent = payload.stdout || "";
  } else {
    const err = payload.stderr || payload.error || "로그를 불러오지 못했습니다.";
    logContent.textContent = err;
  }
}

async function refresh() {
  const profile = profileInput.value.trim() || "default";
  const dockerAll = allCheckbox.checked;
  const url = `/api/summary?profile=${encodeURIComponent(profile)}&docker_all=${dockerAll ? "true" : "false"}`;

  const resp = await fetch(url);
  const payload = await resp.json();
  lastPayload = payload;

  renderCards(payload);
  renderContainers(payload);
}

statusGrid.innerHTML = `<p class="result-summary">새로고침 버튼을 눌러 상태를 불러오세요.</p>`;
containerMeta.textContent = "새로고침 버튼을 누르면 컨테이너 목록을 불러옵니다.";
containersWrap.innerHTML = `<div class="empty">아직 불러온 데이터가 없습니다.</div>`;
logMeta.textContent = "컨테이너 행을 클릭하면 로그가 표시됩니다.";
logContent.textContent = "표시할 로그가 없습니다.";

filterInput?.addEventListener("input", () => {
  if (!lastPayload) return;
  renderContainers(lastPayload);
});

logRefreshButton?.addEventListener("click", async () => {
  if (!selectedContainer) return;
  try {
    await loadLogs(selectedContainer);
  } catch (err) {
    logMeta.textContent = "불러오지 못했습니다.";
    logContent.textContent = err?.message || String(err);
  }
});

refreshButton.addEventListener("click", async () => {
  try {
    containerMeta.textContent = "불러오는 중...";
    await refresh();
  } catch (err) {
    statusGrid.innerHTML = `<p class="result-summary">${escapeHtml(err?.message || String(err))}</p>`;
    containerMeta.textContent = "불러오지 못했습니다.";
    containersWrap.innerHTML = `<div class="empty">불러오지 못했습니다.</div>`;
  }
});
