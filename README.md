# show_colima

Colima 전체 상태 + 떠있는 컨테이너 상태를 웹 화면에서 확인하는 간단한 FastAPI 앱입니다.

## 실행

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

uvicorn app.main:app --host 0.0.0.0 --port 9998 --reload
```

또는:

```bash
./run_dev.sh
```

브라우저에서 `http://localhost:9998` 로 접속하면 됩니다.

## API

- `GET /api/summary?profile=default&docker_all=false`
- `GET /api/colima/status?profile=default&extended=true`
- `GET /api/colima/list`
- `GET /api/docker/ps?all=false`
- `GET /api/docker/info`
