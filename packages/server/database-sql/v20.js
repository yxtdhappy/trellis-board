export const SCHEMA_V20_SQL = `
  CREATE TABLE IF NOT EXISTS system_client_updates_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    upstream_url TEXT NOT NULL DEFAULT '',
    updated_by_user_id TEXT REFERENCES user_account(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS audit_event_witops_agent_request
    ON audit_event(correlation_id)
    WHERE action = 'witops_agent_api_call';
`
