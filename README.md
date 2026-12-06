# pingferry SMTP readiness scan

Microsoft 365 switches off sending with a username and password (Basic SMTP AUTH) by default at the end of December 2026. Everything that still sends mail that way stops: UPS cards, PLCs, building systems, alarm panels, scan-to-email, old business software and scripts.

This scan finds every sender in your Microsoft 365 tenant that still uses SMTP AUTH, works out which device or app is behind it, and writes a short report:

1. which devices stop sending mail at the end of December 2026 if nothing changes;
2. which of them we recommend pingferry for, and what the others need (an update or a settings change);
3. a link to try pingferry free for 14 days, if you want to.

It is read-only, runs in your own admin session, and sends nothing anywhere.

## Two ways to run it

**1. No install: the CSV check.** In the Exchange admin center, open Reports > Mail flow > SMTP AUTH clients report and export it as CSV. Open [pingferry.com/scan](https://pingferry.com/scan/) and drop the file on the page. The page runs in your browser and never uploads the file: its Content Security Policy blocks every network request. Less detail than the script: no subjects, no IPs.

Prefer not to use our website? Download this repository (Code > Download ZIP), unzip it and double-click `web/readiness-csv.html`. It opens in your browser from your own disk and works the same way, offline.

**2. The script**, in your own PowerShell session (Windows PowerShell 5.1, or PowerShell 7 on Windows, macOS or Linux):

```powershell
Install-Module ExchangeOnlineManagement -Scope CurrentUser
Install-Module Microsoft.Graph.Authentication -Scope CurrentUser   # optional, see -SkipGraph

./Invoke-PingferryScan.ps1 -SmtpAuthCsv ./SMTPAuthClients.csv
```

It writes two files to the current folder and opens the report in your browser (`-NoOpen` to skip):

- `pingferry-readiness.html`: the report, for you.
- `pingferry-plan.json`: the same rows without mail addresses, IPs, subjects or tenant name. It only goes to pingferry if you sign up for the trial. It is plain JSON: read it first.

Options: `-TraceDays 90` (default 30) reads more history. `-Organization contoso.com` scans a client tenant (for MSPs) and prefixes the output files with its domain. `-PrefixTenant` adds the tenant domain to the file names. `-SkipGraph` skips Microsoft Graph. `-IncludeAddresses` adds sender addresses and site IPs to the plan file. `-SaveRaw` / `-FromRaw` save the collected data and rebuild the report offline.

### Check the download

Each [release](https://github.com/pingferry/pingferry-scan/releases) lists the SHA-256 checksum of `Invoke-PingferryScan.ps1`. Compare it before you run the script:

```powershell
Get-FileHash ./Invoke-PingferryScan.ps1 -Algorithm SHA256
```

The script is not code-signed yet. If your execution policy blocks it, run `Unblock-File ./Invoke-PingferryScan.ps1` after checking the hash.

## What it reads, and what it never does

Read-only. The script calls only `Get-*` cmdlets and HTTP `GET` requests. A test (`tests/run.ps1`) parses the script and fails if any other command appears, so a `Set-` or `Remove-` can't slip in. Every query is listed at the end of the report.

| Source | What it tells us | Needs |
|---|---|---|
| `Get-TransportConfig`, `Get-EXOCASMailbox` | which mailboxes are allowed to use SMTP AUTH | Exchange admin or Global Reader |
| `Get-MessageTraceV2` | per mail: time, sender, recipient, size, source IP, subject (masked at once: digits become `#`) | same |
| Graph email apps usage report | mailboxes that used "SMTP App" in 180 days | `Reports.Read.All` |
| Graph sign-in logs | Basic-auth SMTP logins, with country and failures | `AuditLog.Read.All`, Entra ID P1/P2 |
| SMTP AUTH clients CSV (`-SmtpAuthCsv`) | Basic vs OAuth and TLS version per sender | you export it |

Nothing leaves your computer. The script never asks for `Mail.Read` and never reads mail content.

**Graph consent.** If your tenant has never used Microsoft Graph PowerShell, the first sign-in asks you to consent to Microsoft's own "Microsoft Graph Command Line Tools" app for the two read scopes above. If you'd rather not, use `-SkipGraph`: the Exchange data and the CSV still find the senders.

## What it can't see

- Devices that only mail on a fault, such as a fire panel or a lab freezer, may send nothing for months. Trigger a test alert, then scan again.
- Several devices behind one mailbox and one public IP look like one sender.
- Device names are worked out from sender names and subjects. One forwarded sample mail settles any doubt.
- On-premises Exchange, GCC High/DoD, and mail sent through other providers.

## How it classifies

The rules are built into the script and into `web/rules.js`. They come from the pingferry device catalogue: per device brand, what the maker says about Microsoft OAuth, with a dated source, plus typical sender names and subjects. `generic-rules.json` adds copiers and apps or scripts. Both files are generated from that catalogue, so please send corrections as an issue rather than editing them by hand.

## Tests

```sh
pwsh -NoProfile -File tests/run.ps1    # script: shared cases, made-up tenant, privacy, HTML escaping, read-only check
node --test tests/scan.test.mjs        # browser code: the same shared cases, CSV parsing
```

`tests/cases.json` holds cases both halves must answer the same way. `tests/fixtures/acme-raw.json` is a made-up tenant (`python3 tests/make_fixture.py` rebuilds it). Both suites run on every push.

## Setup script

The [`setup/`](setup/) folder holds `Connect-PingferryM365.ps1`, the script that connects a tenant to pingferry (step 5 of the [setup guide](https://pingferry.com/docs/m365-setup/)). It is not part of the scan, and unlike the scan it changes Exchange settings: it allows pingferry to send from one mailbox only. See [setup/README.md](setup/README.md).

## Feedback and security

Wrong device name or wrong advice for a device? Open an issue. Found a security problem? See [SECURITY.md](SECURITY.md).

License: [MIT](LICENSE). Fonts: SIL OFL 1.1, see `brand/FONTS-LICENSE.txt`.

pingferry is independent. Microsoft and device brand names belong to their owners.
