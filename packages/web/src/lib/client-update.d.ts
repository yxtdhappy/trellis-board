export type ClientUpdateIndicator = {
  available: boolean
  latestVersion: string | null
}

export declare const EMPTY_CLIENT_UPDATE: Readonly<ClientUpdateIndicator>

export declare function readClientUpdateIndicator(value: unknown): ClientUpdateIndicator | null

export declare function clientVersionUpdateLabel(options: {
  version: string
  updateAvailable?: boolean
  latestVersion?: string | null
}): {
  ariaLabel: string
  tooltip: string
}
