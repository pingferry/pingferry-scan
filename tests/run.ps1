# Tests for Invoke-PingferryScan.ps1. No modules needed:
#   pwsh -NoProfile -File tests/run.ps1
# Exits 1 if any test fails.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$scriptPath = Join-Path (Split-Path -Parent $here) 'Invoke-PingferryScan.ps1'
. $scriptPath

$script:Failed = 0
$script:Passed = 0
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
    if ($Ok) { $script:Passed++ } else { $script:Failed++; Write-Host "FAIL $Name $Detail" -ForegroundColor Red }
}

# 1. Shared cases (same file as the browser tests).
$cases = (Get-Content -Raw (Join-Path $here 'cases.json') | ConvertFrom-Json).cases
foreach ($c in $cases) {
    $subjects = @($c.subjects | ForEach-Object { [pscustomobject]@{ pattern = $_.pattern; count = $_.count } })
    $class = Get-SenderClass -Address $c.address -Subjects $subjects
    $rec = Get-Recommendation -Class $class -Auth $c.auth -Messages $c.messages -PerDay $c.perDay -RecipientScope $c.scope -StaticIp $c.staticIp -Allowed $c.allowed -SeenInUsage $c.usage
    $got = @{ id = $class.id; category = $class.category; status = $class.status; confidence = $class.confidence; route = $rec.route; alternative = $rec.alternative; identify = [bool]$rec.identify }
    foreach ($p in $c.expect.PSObject.Properties) {
        Check "$($c.name): $($p.Name)" ($got[$p.Name] -eq $p.Value) ("want '{0}' got '{1}'" -f $p.Value, $got[$p.Name])
    }
}

# 1b. Every route sits in the same dashboard group as in the browser code.
$groupMap = (Get-Content -Raw (Join-Path $here 'cases.json') | ConvertFrom-Json).groups
foreach ($p in $groupMap.PSObject.Properties) { Check "group of $($p.Name)" ((Get-Group $p.Name) -eq $p.Value) }
Check 'every route has a group' (@($script:RouteText.Keys | Where-Object { -not $groupMap.PSObject.Properties[$_] }).Count -eq 0)

# 2. The made-up tenant end to end.
$out = Join-Path ([System.IO.Path]::GetTempPath()) ('pf-test-' + [guid]::NewGuid())
& $scriptPath -FromRaw (Join-Path $here 'fixtures/acme-raw.json') -OutputFolder $out -IncludeAddresses -NoOpen | Out-Null
$plan = Get-Content -Raw (Join-Path $out 'pingferry-plan.json') | ConvertFrom-Json
$want = [ordered]@{
    'ups-dc@acme.com'     = 'pingferry'   # one public IP: connector is the alternative
    'ups-branch@acme.com' = 'pingferry'   # dynamic IP, external recipient
    'backup@acme.com'     = 'update'
    'plc-line2@acme.com'  = 'pingferry'
    'reports@acme.com'    = 'pingferry'
    'bob@acme.com'        = 'client'
    'alice@acme.com'      = 'ok-oauth'
    'oldfax@acme.com'     = 'disable'
    'info@acme.com'       = 'disable'
}
foreach ($k in $want.Keys) {
    $rows = @($plan.senders | Where-Object { $_.address -eq $k })
    Check "fixture $k" ($rows.Count -eq 1 -and $rows[0].recommendation -eq $want[$k]) ("got: " + (($rows | ForEach-Object recommendation) -join ','))
}
$scanner = @($plan.senders | Where-Object { $_.address -eq 'scanner@acme.com' })
Check 'fixture: shared copier split into two sites' ($scanner.Count -eq 2 -and @($scanner | Where-Object recommendation -eq 'not-focus').Count -eq 2)
Check 'fixture: oldfax@ offers pingferry for alarm-only devices' (@($plan.senders | Where-Object { $_.address -eq 'oldfax@acme.com' -and $_.alternative -eq 'pingferry' }).Count -eq 1)
Check 'fixture: info@ (password guessing) gets no pingferry option' (@($plan.senders | Where-Object { $_.address -eq 'info@acme.com' -and -not $_.alternative }).Count -eq 1)
Check 'fixture: info@ has a security finding' (@($plan.senders | Where-Object { $_.address -eq 'info@acme.com' -and $_.security_finding }).Count -eq 1)
Check 'fixture: report script over 3 MB' (@($plan.senders | Where-Object { $_.address -eq 'reports@acme.com' -and $_.max_message_size_mb -gt 3 }).Count -eq 1)

# 3. Default plan file holds no addresses, IPs or subjects.
$out2 = Join-Path ([System.IO.Path]::GetTempPath()) ('pf-test-' + [guid]::NewGuid())
& $scriptPath -FromRaw (Join-Path $here 'fixtures/acme-raw.json') -OutputFolder $out2 -NoOpen | Out-Null
$planText = Get-Content -Raw (Join-Path $out2 'pingferry-plan.json')
Check 'plan: no mail addresses' ($planText -notmatch '@')
Check 'plan: no IP addresses' ($planText -notmatch '\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b')
Check 'plan: no subjects' ($planText -notmatch 'Self-test|Scan from|Störung')

# 4. Hostile subjects and addresses can't inject HTML into the report.
$raw = Get-Content -Raw (Join-Path $here 'fixtures/acme-raw.json') | ConvertFrom-Json
$evil = '<script>alert(1)</script>'
$raw.trace[0].subject = $evil
$raw.tenant.defaultDomain = '"><img src=x onerror=alert(1)>'
$html = Get-ReportHtml (Invoke-Analyze $raw)
Check 'report: subject is escaped' ($html -notmatch '<script>alert')
Check 'report: tenant name is escaped' ($html -notmatch '<img src=x')
Check 'report: loads nothing from the internet' ($html -notmatch '<(script|link|img)[^>]+(src|href)="https?:')

# 4b. The quote link carries the plan without addresses, IPs or subjects.
$m = [regex]::Match($html, 'href="https://pingferry\.com/pilot/#plan=([A-Za-z0-9_-]+)"')
Check 'report: has a quote link' $m.Success
if ($m.Success) {
    $b = $m.Groups[1].Value.Replace('-', '+').Replace('_', '/')
    $b += '=' * ((4 - $b.Length % 4) % 4)
    $txt = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b))
    $q = $txt | ConvertFrom-Json
    Check 'quote link: is a plan' ($q.format -eq 'pingferry-plan/1' -and @($q.senders).Count -gt 0)
    Check 'quote link: no addresses or IPs' ($txt -notmatch '@' -and $txt -notmatch '\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b')
}

# 5. Masking.
Check 'mask digits' ((Get-MaskedSubject 'UPS 3 on battery since 06:14') -eq 'UPS # on battery since ##:##')
Check 'mask addresses' ((Get-MaskedSubject 'Alarm for ops@acme.com') -eq 'Alarm for <address>')

# 6. CSV columns are found by loose names (real export headers vary).
$rows = @(
    [pscustomobject]@{ 'Sender address' = 'UPS@acme.com'; 'Authentication protocol' = 'TlsAuthLogin'; 'TLS 1.0' = '0%'; 'TLS 1.1' = '0%'; 'TLS 1.2' = '100%'; 'Messages sent' = '33' },
    [pscustomobject]@{ 'Sender address' = 'ups@acme.com'; 'Authentication protocol' = 'XOAUTH2'; 'TLS 1.0' = '0%'; 'TLS 1.1' = '0%'; 'TLS 1.2' = '100%'; 'Messages sent' = '2' }
)
$e = @(ConvertFrom-SmtpAuthRows $rows)
Check 'csv: rows merged per sender' ($e.Count -eq 1 -and $e[0].messages -eq 35)
Check 'csv: Basic and OAuth both seen' ($e[0].auth -eq 'both')
Check 'csv: TLS versions' (($e[0].tls -join ',') -eq '1.2')

# 6b. Semicolon-delimited German Excel CSV file.
$semiCsv = Join-Path ([System.IO.Path]::GetTempPath()) ('pf-semi-' + [guid]::NewGuid() + '.csv')
"Absenderadresse;Authentifizierungsprotokoll;TLS 1.0;TLS 1.2;Gesendete Nachrichten`nups@firma.de;TlsAuthLogin;100%;0%;12`n" | Set-Content -Path $semiCsv -Encoding UTF8
$semiRes = @(Import-SmtpAuthCsv $semiCsv)
Check 'csv: German semicolon file parsed' ($semiRes.Count -eq 1 -and $semiRes[0].sender -eq 'ups@firma.de' -and $semiRes[0].auth -eq 'basic' -and ($semiRes[0].tls -join ',') -eq '1.0' -and $semiRes[0].messages -eq 12)

# 6c. Blind-scan warning when org-wide SMTP AUTH is ON and no discovery sources exist.
$blindRaw = [pscustomobject]@{
    scanVersion = '0.1.0'; scannedAt = '2026-11-21T12:00:00Z'; traceDays = 30
    tenant = [pscustomobject]@{ orgSmtpAuthDisabled = $false; defaultDomain = 'blind.example'; acceptedDomains = @('blind.example') }
    mailboxes = @([pscustomobject]@{ address = 'ups@blind.example'; disabled = $null })
    usage = $null; signIns = $null; eac = $null; trace = @(); notes = @(); queries = @()
}
$blindAnalysis = Invoke-Analyze $blindRaw
$blindHtml = Get-ReportHtml $blindAnalysis
Check 'blind scan: flagged as discoveryBlind' ($blindAnalysis.discoveryBlind -eq $true)
Check 'blind scan: HTML warns instead of saying 0 devices' ($blindHtml -match 'Scan incomplete' -and $blindHtml -match 'Limited visibility' -and $blindHtml -notmatch '0 devices will stop')

# 6d. Rich HTML output surfaces badges, evidence, summary stats, tier, and tenant-prefixed filenames.
$acmeRes = Invoke-Analyze (Get-Content -Raw (Join-Path $here 'fixtures/acme-raw.json') | ConvertFrom-Json)
$acmeHtml = Get-ReportHtml $acmeRes
Check 'html: shows summary stats and Essentials tier (4 devices)' ($acmeHtml -match 'class="stats"' -and $acmeHtml -match 'Essentials plan, up to 10 devices[^<]*€29 / \$33 per month')
Check 'html: surfaces large attachment pill (> 2.9 MB)' ($acmeHtml -match 'max [0-9.]+ MB')
Check 'html: surfaces legacy TLS pill' ($acmeHtml -match 'TLS 1\.[01]')
$out3 = Join-Path ([System.IO.Path]::GetTempPath()) ('pf-test-' + [guid]::NewGuid())
& $scriptPath -FromRaw (Join-Path $here 'fixtures/acme-raw.json') -OutputFolder $out3 -PrefixTenant -NoOpen | Out-Null
Check 'msp: -PrefixTenant names files with tenant domain' ((Test-Path (Join-Path $out3 'pingferry-readiness-acme.com.html')) -and (Test-Path (Join-Path $out3 'pingferry-plan-acme.com.json')))

# 7. Read-only: the script may only call these commands. Anything that
#    could change a tenant (Set-, New-, Remove-, Add-, Enable-, ...) fails here.
$allowed = @(
    'Get-TransportConfig', 'Get-AcceptedDomain', 'Get-EXOCASMailbox', 'Get-MessageTraceV2', 'Get-ConnectionInformation',
    'Connect-ExchangeOnline', 'Connect-MgGraph', 'Get-MgContext', 'Invoke-MgGraphRequest',
    'Get-Module', 'Get-Date', 'Get-Content', 'Import-Csv', 'ConvertFrom-Json', 'ConvertTo-Json', 'Set-Content', 'New-Item',
    'Test-Path', 'Join-Path', 'Invoke-Item', 'Split-Path', 'Start-Sleep', 'Write-Host', 'Out-Null', 'New-Object', 'Set-StrictMode',
    'Select-Object', 'Sort-Object', 'Group-Object', 'Where-Object', 'ForEach-Object', 'Measure-Object'
)
$ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$null, [ref]$null)
$own = @($ast.FindAll({ $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object Name)
$calls = $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true)
foreach ($c in $calls) {
    $name = $c.GetCommandName()
    if (-not $name) { continue }          # & $scriptblock
    if ($name -in $own) { continue }
    Check "read-only: $name" ($name -in $allowed) "(line $($c.Extent.StartLineNumber)) is not on the read-only allowlist"
    if ($name -eq 'Invoke-MgGraphRequest') {
        Check "read-only: Graph call on line $($c.Extent.StartLineNumber) is GET" ($c.Extent.Text -match '-Method GET')
    }
}

# 8. Collection against fake Exchange and Graph cmdlets: windows, batches,
#    pagination and the Graph calls run without errors.
function Assert-Module { }
function Get-ConnectionInformation { [pscustomobject]@{ State = 'Connected'; Organization = 'lab.example' } }
function Get-MgContext { [pscustomobject]@{ Scopes = @('Reports.Read.All', 'AuditLog.Read.All'); TenantId = 'lab.example' } }
function Get-TransportConfig { [pscustomobject]@{ SmtpClientAuthenticationDisabled = $false } }
$script:AcceptedDomainCalls = 0
function Get-AcceptedDomain { $script:AcceptedDomainCalls++; [pscustomobject]@{ DomainName = 'lab.example'; Default = $true } }
function Get-EXOCASMailbox { [pscustomobject]@{ PrimarySmtpAddress = 'Alerts@lab.example'; SmtpClientAuthenticationDisabled = $false }; [pscustomobject]@{ PrimarySmtpAddress = 'ops@lab.example'; SmtpClientAuthenticationDisabled = $null } }
$script:TraceQueries = @()
function Get-MessageTraceV2 {
    param($SenderAddress, $StartDate, $EndDate, $ResultSize, $StartingRecipientAddress)
    $script:TraceQueries += , @{ start = $StartDate; end = $EndDate; next = $StartingRecipientAddress }
    $n = 3
    if ($script:TraceQueries.Count -eq 1) { $n = 5000 }   # first query is full: forces a second page
    for ($i = 0; $i -lt $n; $i++) {
        [pscustomobject]@{ MessageTraceId = "tid-$($script:TraceQueries.Count)-$i"; Received = $EndDate.AddMinutes(-$i - 1); SenderAddress = 'alerts@lab.example'; RecipientAddress = "ops$i@lab.example"; Subject = "UPS: On battery power $i"; Status = 'Delivered'; FromIP = '203.0.113.9'; Size = 2048 }
    }
}
function Invoke-MgGraphRequest {
    param($Method, $Uri, $OutputFilePath)
    if ($OutputFilePath) {
        "Report Refresh Date,User Principal Name,Display Name,Is Deleted,Last Activity Date,SMTP App`n2026-11-20,alerts@lab.example,Alerts,False,2026-11-20,Yes`n2026-11-20,ops@lab.example,Ops,False,2026-11-20," | Set-Content -Path $OutputFilePath
        return
    }
    @{ value = @(@{ userPrincipalName = 'alerts@lab.example'; ipAddress = '203.0.113.9'; location = @{ countryOrRegion = 'DE' }; status = @{ errorCode = 0 }; createdDateTime = '2026-11-20T10:00:00Z' }); '@odata.nextLink' = $null }
}
$TraceDays = 12
$script:Queries.Clear(); $script:Notes.Clear()
$raw = Invoke-Collect
Check 'collect: 2 ten-day windows, first one paged' ($script:TraceQueries.Count -eq 3 -and $script:TraceQueries[1].next -eq 'ops4999@lab.example') ("queries: $($script:TraceQueries.Count)")
Check 'collect: usage report read' (@($raw.usage).Count -eq 1 -and $raw.usage[0].upn -eq 'alerts@lab.example')
Check 'collect: sign-ins read' (@($raw.signIns).Count -eq 1)
Check 'collect: subjects masked on read' (@($raw.trace | Where-Object { $_.subject -match '[0-9]' }).Count -eq 0)
$res = Invoke-Analyze $raw
$lab = @($res.senders | Where-Object address -eq 'alerts@lab.example')
Check 'collect: lab device found and classified' ($lab.Count -eq 1 -and $lab[0].class.id -eq 'apc-nmc' -and $lab[0].auth -eq 'basic') ("got: $($lab | ForEach-Object { $_.class.id })")
Check 'collect: Get-AcceptedDomain called only once' ($script:AcceptedDomainCalls -eq 1) ("got: $script:AcceptedDomainCalls")

Write-Host ("{0} passed, {1} failed" -f $script:Passed, $script:Failed)
if ($script:Failed) { exit 1 }
