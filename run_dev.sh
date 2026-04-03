#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-9998}"
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT}" --reload

