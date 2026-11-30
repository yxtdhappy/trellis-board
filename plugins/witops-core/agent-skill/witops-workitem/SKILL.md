---
name: witops-workitem
description: "Use when the user asks to create a WitOps task or Bug linked to an existing R-number requirement, including 创建任务, 创建缺陷, 提缺陷, 拆任务, or combining that with a local Trellis task. Do not use for creating requirements."
---

# WitOps Work Item

Create only WitOps tasks and Bugs. Requirements are read-only inputs and must already exist as an `R...` number. Product-mode and project-mode requirements use the same flow.

The Node CLI is the only transport. It reads the Board discovery file and calls the local `witops-core` HTTP API. Never ask for a WitOps password, token, Cookie, or Authorization header.

Commands below use `<skill-dir>` for the directory containing this `SKILL.md`; do not assume the project working directory contains the script, and keep the quotes when invoking it.

## Required order

1. Run:

   ```text
   node "<skill-dir>/scripts/witops-agent.mjs" status --format json
   ```

   If the plugin is unreachable or disabled, ask the user to enable `witops-core` in Board's plugin page. If authentication is missing, ask the user to open the existing WitOps panel and log in.

2. Require the user to provide an existing requirement number matching `^R[0-9]+$`. Do not create a requirement and do not guess one from a title.

3. Read the requirement:

   ```text
   node "<skill-dir>/scripts/witops-agent.mjs" requirement --code R37097 --format json
   ```

   Use its `storyId`, product/project mode, module, iteration, priority, assignee, and dates. User-specified fields override derived values; never invent a missing `storyId`.

4. If the user wants a new local Trellis task, create it first through the existing Trellis task workflow and get its task directory. Do not duplicate Trellis task creation in this skill. If a current Trellis task should receive the link, keep its directory name.

   For linking, the task key is:

   ```text
   <repositoryId>::<task-directory-name>
   ```

   `repositoryId` comes from `status.projects[].repositoryId`; match the project `path` to the current repository. A repository object returned by `trellis.projects` contains `repositoryId`, so do not derive it from the platform R-number.

   If the current repository is not present in `status.projects`, ask the user to add/associate it in Board before retrying. Do not guess a repository ID.

5. Query only the catalog values needed to fill missing fields:

   ```text
   node "<skill-dir>/scripts/witops-agent.mjs" catalog projects --kind product --format json
   node "<skill-dir>/scripts/witops-agent.mjs" catalog projects --kind project --format json
   node "<skill-dir>/scripts/witops-agent.mjs" catalog modules --product-id 1285 --format json
   node "<skill-dir>/scripts/witops-agent.mjs" catalog modules --project-id 42 --format json
   node "<skill-dir>/scripts/witops-agent.mjs" catalog users --query 张三 --format json
   node "<skill-dir>/scripts/witops-agent.mjs" catalog dictionaries --kind bug --format json
   ```

   For a Bug, use the platform defect-reason mapping returned by the API; do not treat `bugCategory` as universally authoritative when `systemEnv` or dictionary configuration indicates a different source.

6. Write a temporary payload JSON. It must contain `kind` (`task` or `bug`), `requirementCode`, `fields`, and, when linking, `taskKey`.

7. Preview without writing:

   ```text
   node "<skill-dir>/scripts/witops-agent.mjs" preview --file payload.json --format json
   ```

   Show the requirement summary, product/project mode, normalized payload, field sources, missing fields, warnings, `idempotencyKey`, and `payloadHash`. Stop if a required value is still missing.

8. Ask the user to explicitly confirm the actual create operation. A general request such as “create a task” can be the original intent, but the preview and missing-field review must still happen. Never pass `--confirm` before that review.

9. Create with the exact preview values:

   ```text
   node "<skill-dir>/scripts/witops-agent.mjs" create --file payload.json --confirm --idempotency-key "<preview idempotencyKey>" --payload-hash "<preview payloadHash>" --format json
   ```

10. Poll the operation until it is terminal:

    ```text
    node "<skill-dir>/scripts/witops-agent.mjs" result --idempotency-key "<idempotencyKey>" --format json
    ```

    Exit code `5` means retryable pending/unknown state. Verify the returned T/B code, story number, title, assignee, priority, module, dates, and `task.json.meta.witops` when linked. Exit code `6` is a terminal platform failure. Never retry a write by guessing; reuse the same idempotency key.

11. Only when the API says `linkPending` and the Trellis task exists, retry writeback:

    ```text
    node "<skill-dir>/scripts/witops-agent.mjs" link-retry --idempotency-key "<idempotencyKey>" --task-key "<repositoryId>::<task-directory-name>" --format json
    ```

## Payload shape

```json
{
  "kind": "task",
  "requirementCode": "R37097",
  "fields": {
    "name": "实现订单筛选",
    "categoryDicConfigCode": "1",
    "assignedToUserId": 161,
    "priorityDicConfigCode": "3",
    "dateRange": ["2026-12-01", "2026-12-04"],
    "description": "可选任务描述"
  },
  "taskKey": "repository-id::11-30-order-filter"
}
```

Bug descriptions must contain the six sections: problem, screenshot/log, prerequisites, steps, data at failure, and expected result. If the Bug is linked to a Trellis task, add the actual task title and `.trellis/tasks/<task-dir>/prd.md` path. Do not claim a linked task file exists until it has been read.

## Recovery rules

- `saveUnknown`: query the operation and platform detail before any retry; never force a second save.
- `flowStartUnknown`: query first; only an explicit `retryFlowStart` path may continue the flow.
- `verifyPending`: keep polling; do not call `link-retry` before `completed`.
- `linkPending`: the platform record exists. Do not create another record; retry only the local meta writeback.
- If the local Trellis task was created before the WitOps call and the WitOps call fails terminally, leave the local task intact and report it; do not delete it or create a replacement without explicit user direction.
- A network failure after submission is not proof that creation failed. Reuse the same idempotency key and inspect the operation first.

See `references/api.md` for exact command forms, output, and exit codes.
