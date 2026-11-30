import { requestJson } from '../request.ts'
import { flag, optionalText, record, text } from './readers.ts'
import type { ClientUpdatesConfig, ClientUpdatesTestResult } from './types.ts'

function readClientUpdatesConfig(raw: unknown): ClientUpdatesConfig {
  const row = record(raw)
  const upstreamUrl = text(row.upstreamUrl ?? row.upstream_url)
  const mode = row.mode === 'remote' || Boolean(upstreamUrl) ? 'remote' : 'local'
  const updatedByRow = row.updatedBy ? record(row.updatedBy) : null
  const updatedBy =
    updatedByRow && text(updatedByRow.id)
      ? {
          id: text(updatedByRow.id),
          username: text(updatedByRow.username),
          displayName: text(updatedByRow.displayName ?? updatedByRow.display_name),
        }
      : null
  return {
    mode,
    upstreamUrl,
    localDir: text(row.localDir ?? row.local_dir),
    updatedAt: optionalText(row.updatedAt ?? row.updated_at),
    updatedBy,
  }
}

function readClientUpdatesTestResult(raw: unknown): ClientUpdatesTestResult {
  const row = record(raw)
  const status = row.status == null ? null : Number(row.status)
  return {
    ok: flag(row.ok),
    upstreamUrl: text(row.upstreamUrl ?? row.upstream_url),
    manifestUrl: text(row.manifestUrl ?? row.manifest_url),
    status: Number.isFinite(status) ? status : null,
    version: optionalText(row.version),
    file: optionalText(row.file),
    error: optionalText(row.error),
  }
}

export async function fetchClientUpdatesConfig(): Promise<ClientUpdatesConfig> {
  const { data } = await requestJson<unknown>('/api/admin/client-updates/config')
  return readClientUpdatesConfig(record(data).config ?? data)
}

export async function updateClientUpdatesConfig(input: {
  upstreamUrl: string
}): Promise<ClientUpdatesConfig> {
  const { data } = await requestJson<unknown>('/api/admin/client-updates/config', {
    method: 'PATCH',
    body: input,
  })
  return readClientUpdatesConfig(record(data).config ?? data)
}

export async function testClientUpdatesConfig(input: {
  upstreamUrl?: string
}): Promise<ClientUpdatesTestResult> {
  const { data } = await requestJson<unknown>('/api/admin/client-updates/config/test', {
    method: 'POST',
    body: input,
  })
  return readClientUpdatesTestResult(record(data).result ?? data)
}
