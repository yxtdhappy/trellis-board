export const SCHEMA_V21_SQL = `
  CREATE TABLE IF NOT EXISTS task_external_ref (
    id TEXT PRIMARY KEY,
    task_uid TEXT NOT NULL,
    project_id TEXT NOT NULL,
    task_space_id TEXT NOT NULL,
    namespace TEXT NOT NULL,
    ref TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('reserved', 'active', 'conflict', 'revoked')),
    task_key TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}',
    reservation_id TEXT,
    reservation_expires_at TEXT,
    owner_plugin_id TEXT,
    legacy INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS task_external_ref_live_ref
    ON task_external_ref(namespace, ref)
    WHERE state IN ('reserved', 'active');

  CREATE UNIQUE INDEX IF NOT EXISTS task_external_ref_live_task
    ON task_external_ref(task_uid, namespace)
    WHERE state IN ('reserved', 'active');

  CREATE INDEX IF NOT EXISTS task_external_ref_project
    ON task_external_ref(project_id, namespace, state);

  CREATE INDEX IF NOT EXISTS task_external_ref_task
    ON task_external_ref(task_uid);

  CREATE INDEX IF NOT EXISTS task_external_ref_reservation
    ON task_external_ref(reservation_id)
    WHERE reservation_id IS NOT NULL;
`
