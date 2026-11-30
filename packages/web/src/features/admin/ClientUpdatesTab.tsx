import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import * as admin from '@/api/admin'
import type { ClientUpdatesConfig, ClientUpdatesTestResult } from '@/api/admin'
import { formatTime } from '@/lib/admin-shared'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Panel } from '@/components/ui/panel'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusPill } from '@/components/ui/status-pill'

export function ClientUpdatesTab() {
  const [config, setConfig] = useState<ClientUpdatesConfig | null>(null)
  const [upstreamUrl, setUpstreamUrl] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [testResult, setTestResult] = useState<ClientUpdatesTestResult | null>(null)

  const loadConfig = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const next = await admin.fetchClientUpdatesConfig()
      setConfig(next)
      setUpstreamUrl(next.upstreamUrl)
    } catch (error) {
      setLoadError(admin.formatError(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  async function save(targetUrl: string) {
    setSaving(true)
    try {
      const saved = await admin.updateClientUpdatesConfig({ upstreamUrl: targetUrl })
      setConfig(saved)
      setUpstreamUrl(saved.upstreamUrl)
      setTestResult(null)
      toast.success(
        saved.mode === 'remote'
          ? '已切换为在线更新源，配置已立即生效'
          : '已恢复为服务端本地目录托管，配置已立即生效',
      )
    } catch (error) {
      toast.error(admin.formatError(error))
    } finally {
      setSaving(false)
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void save(upstreamUrl.trim())
  }

  async function handleTest() {
    const trimmed = upstreamUrl.trim()
    if (!trimmed) {
      toast.error('请先填写在线更新源地址后再测试连接')
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const result = await admin.testClientUpdatesConfig({ upstreamUrl: trimmed })
      setTestResult(result)
      if (result.ok) {
        toast.success(`连通正常，检测到版本 v${result.version}`)
      } else {
        toast.error(result.error || '连接在线更新源失败')
      }
    } catch (error) {
      toast.error(admin.formatError(error))
    } finally {
      setTesting(false)
    }
  }

  if (loading) {
    return (
      <Panel className="flex flex-col gap-3 p-4">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-48" />
      </Panel>
    )
  }

  if (loadError && !config) {
    return (
      <Alert variant="destructive">
        <AlertTitle>无法加载客户端更新配置</AlertTitle>
        <AlertDescription className="flex items-center justify-between gap-3">
          <span>{loadError}</span>
          <Button variant="outline" size="sm" onClick={() => void loadConfig()}>
            重试
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  const isRemote = config?.mode === 'remote'
  const dirty = upstreamUrl.trim() !== (config?.upstreamUrl ?? '')

  return (
    <div className="flex flex-col gap-3.5">
      <Panel className="flex flex-col gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold">桌面客户端更新源</h2>
              <StatusPill tone={isRemote ? 'info' : 'neutral'}>
                {isRemote ? '在线更新源' : '本地目录'}
              </StatusPill>
            </div>
            <p className="text-xs text-muted-foreground">
              桌面客户端统一请求本服务端的 <code>/client-updates/*</code>{' '}
              检查与下载更新。此处修改后立即热生效，无需重启服务端或重新打包客户端。
            </p>
          </div>
          {config?.updatedAt ? (
            <div className="text-right text-xs text-muted-foreground">
              <div>最近更新：{formatTime(config.updatedAt)}</div>
              {config.updatedBy ? (
                <div>操作人：{config.updatedBy.displayName || config.updatedBy.username}</div>
              ) : null}
            </div>
          ) : null}
        </div>

        <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <Field>
            <FieldLabel htmlFor="client-updates-upstream-url">在线更新源地址（可选）</FieldLabel>
            <Input
              id="client-updates-upstream-url"
              type="url"
              value={upstreamUrl}
              onChange={(event) => {
                setUpstreamUrl(event.target.value)
                setTestResult(null)
              }}
              placeholder="http://oss.weintdata.cn:9000/comm-fat/weint-spec-board"
              disabled={saving}
              autoComplete="off"
              spellCheck={false}
            />
            <FieldDescription>
              留空时默认从服务端本地/挂载目录读取（<code>{config?.localDir || '-'}</code>
              ）。填写 MinIO OSS 或静态文件根地址（需允许匿名 HTTP
              只读）后，服务端将自动透明流式代理 <code>latest.json</code> 与便携 <code>.zip</code>{' '}
              包。
            </FieldDescription>
          </Field>

          {testResult ? (
            <Alert variant={testResult.ok ? 'default' : 'destructive'}>
              <AlertTitle>{testResult.ok ? '连通性检查通过' : '连通性检查未通过'}</AlertTitle>
              <AlertDescription className="text-xs">
                {testResult.ok ? (
                  <span>
                    已从 <code>{testResult.manifestUrl}</code> 读取有效清单：版本{' '}
                    <strong>v{testResult.version}</strong>，安装包 <code>{testResult.file}</code>。
                  </span>
                ) : (
                  <span>
                    请求 <code>{testResult.manifestUrl}</code> 失败：
                    {testResult.error || `HTTP ${testResult.status ?? '未知错误'}`}
                  </span>
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={saving || !dirty}>
              {saving ? '保存中…' : '保存配置'}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={saving || testing || !upstreamUrl.trim()}
              onClick={() => void handleTest()}
            >
              {testing ? '测试中…' : '测试连接'}
            </Button>
            {isRemote ? (
              <Button
                type="button"
                variant="ghost"
                disabled={saving || testing}
                onClick={() => void save('')}
              >
                恢复本地目录
              </Button>
            ) : null}
          </div>
        </form>
      </Panel>

      <Panel className="flex flex-col gap-1.5 p-4 text-xs text-muted-foreground">
        <div className="font-medium text-foreground">发版注意事项</div>
        <ul className="list-disc space-y-1 pl-4">
          <li>
            无论使用本地目录还是 MinIO OSS，发布新版本时都应<strong>先上传 .zip 便携包</strong>
            ，确认完成后再覆盖 <code>latest.json</code>，避免客户端读到新清单时下载返回 404。
          </li>
          <li>
            在线更新源地址仅允许 <code>http://</code> 或 <code>https://</code>
            ，不支持内嵌账号密码、查询参数或路径穿越片段。
          </li>
        </ul>
      </Panel>
    </div>
  )
}
