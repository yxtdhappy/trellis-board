# WitOps Agent API

The skill calls the local `witops-core` plugin through `node "<skill-dir>/scripts/witops-agent.mjs"`, where `<skill-dir>` is the directory containing `SKILL.md`.
The CLI reads `plugin-agent-api.json`, uses its short-lived local token, and never
writes the token to disk or terminal output.

## Commands

```text
witops-agent.mjs status
witops-agent.mjs requirement --code R37097
witops-agent.mjs catalog projects [--kind product|project]
witops-agent.mjs catalog modules (--product-id <id> | --project-id <id>)
witops-agent.mjs catalog users [--query <text>]
witops-agent.mjs catalog dictionaries [--kind task|bug]
witops-agent.mjs catalog flows [--kind task|bug]
witops-agent.mjs preview --file payload.json
witops-agent.mjs create --file payload.json --confirm --idempotency-key <key> --payload-hash <hash>
witops-agent.mjs result --idempotency-key <key>
witops-agent.mjs link-retry --idempotency-key <key> [--task-key <key>]
```

All commands accept `--format json|markdown`. JSON is the default because it is
easiest for an agent to consume. Every API response includes `requestId`.

## Discovery

The CLI tries, in order:

1. `--discovery <path>`
2. `TRELLIS_AGENT_API_FILE`
3. Board desktop's platform-specific data directory
4. the current project's root or `.trellis` directory

The `witops-core` entry must contain a loopback URL and a Bearer token. The CLI
rejects non-loopback URLs before making a request.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Operation completed |
| `2` | CLI argument or input payload error |
| `3` | Plugin disabled, discovery missing, or local API unreachable |
| `4` | WitOps not logged in or session expired |
| `5` | Retryable/unknown/pending operation |
| `6` | Terminal API or platform failure |

## API calls used

```text
GET  /status
GET  /requirement?code=R...
GET  /catalog/projects?kind=...
GET  /catalog/modules?productId=...|projectId=...
GET  /catalog/users?query=...
GET  /catalog/dictionaries?kind=...
GET  /flows?kind=...
POST /preview
POST /create
GET  /operation?idempotencyKey=...
POST /link
```

The CLI adds `x-request-id` to every request. `preview` is read-only.
`create` requires the preview's idempotency key and payload hash and must not be
called without explicit user confirmation.
An HTTP `202` response is a resumable pending state: `ok=false`, `pending=true`,
and `operation.stage` identifies the next recovery step. Only
`operation.ok=true` means the platform record, flow, detail verification, and
Trellis link are complete.
