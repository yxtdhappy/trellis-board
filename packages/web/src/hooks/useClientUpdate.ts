import { useEffect, useState } from 'react'
import { invoke, listen } from '@/desktop/tauri'
import {
  EMPTY_CLIENT_UPDATE,
  readClientUpdateIndicator,
  type ClientUpdateIndicator,
} from '@/lib/client-update.js'

export function useClientUpdate(enabled: boolean): ClientUpdateIndicator {
  const [state, setState] = useState<ClientUpdateIndicator>(EMPTY_CLIENT_UPDATE)

  useEffect(() => {
    if (!enabled || !invoke) return
    let active = true
    let receivedEvent = false
    let stop: (() => void) | undefined

    if (listen) {
      void listen('update-status-changed', (event) => {
        const next = readClientUpdateIndicator(event.payload)
        if (!active || !next) return
        receivedEvent = true
        setState(next)
      }).then((unlisten) => {
        if (active) stop = unlisten
        else unlisten()
      })
    }

    invoke('update_status')
      .then((value) => {
        if (!active || receivedEvent) return
        const next = readClientUpdateIndicator(value)
        if (next) setState(next)
      })
      .catch(() => {
        /* 旧客户端未提供更新状态命令时保持默认无提示 */
      })

    return () => {
      active = false
      stop?.()
    }
  }, [enabled])

  return enabled && invoke ? state : EMPTY_CLIENT_UPDATE
}
