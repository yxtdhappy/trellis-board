# API E2E Report

## Scenario
Verify real `packages/server/index.js` process with isolated `TRELLIS_BOARD_DATA_DIR` and port `4517`:
1. `POST /api/auth/login` with default admin returns `200` and `expiresAt` ≈ 168 hours (7 days) from login.
2. After shifting `user_session.last_seen_at` back by 10 minutes and `expires_at` back by 1 hour, `GET /api/auth/me` with the session cookie returns `200` and slides `expires_at` forward to `now + 168h`.

## Evidence
- Command: local Node E2E script spawning `packages/server/index.js` with `PORT=4517`, `TRELLIS_BOARD_MODE=team`, `TRELLIS_BOARD_BASE_PATH=`, isolated `TRELLIS_BOARD_DATA_DIR`.
- Result JSON:
  ```json
  {
    "ok": true,
    "loginTtlHours": 168,
    "shiftedExpiresAt": "2026-12-09T00:38:03.004Z",
    "slidExpiresAt": "2026-12-09T01:38:03.012Z"
  }
  ```
- Cleanup: server process terminated via `SIGTERM` and temporary data directory removed.

## Status
PASS
