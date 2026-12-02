param(
  [Parameter(Mandatory = $true)]
  [string[]] $RequestIds
)

$client = Get-Content -LiteralPath "$env:LOCALAPPDATA\TrellisBoard\data\client.json" -Raw |
  ConvertFrom-Json
$loginBody = @{
  username = $client.username
  password = $client.password
} | ConvertTo-Json -Compress
$webSession = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$baseUrl = $client.serverUrl.TrimEnd('/')

Invoke-RestMethod -Uri "$baseUrl/api/auth/login" -Method Post -WebSession $webSession `
  -ContentType 'application/json' -Body $loginBody | Out-Null

foreach ($requestId in $RequestIds) {
  $encoded = [Uri]::EscapeDataString($requestId)
  $response = Invoke-RestMethod -Uri "$baseUrl/api/admin/audit?requestId=$encoded" `
    -WebSession $webSession
  foreach ($event in @($response.events)) {
    [pscustomobject]@{
      RequestId = $event.correlationId
      Action = $event.action
      Result = $event.result
      OccurredAt = $event.occurredAt
      Detail = $event.detail | ConvertTo-Json -Compress -Depth 10
    }
  }
}
