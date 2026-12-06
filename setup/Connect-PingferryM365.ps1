<#
.SYNOPSIS
    Sets up and verifies least-privilege Exchange Online RBAC for Pingferry
    (Steps 5 and 6 of docs/m365-setup.md).

.DESCRIPTION
    Connects to Exchange Online (if not already connected), unlocks tenant
    customisation if required, creates the Exchange service principal pointer,
    creates a management scope restricted to one sending mailbox, assigns
    "Application Mail.Send" limited to that scope, and verifies authorisation.

    Re-running the script is safe: existing objects with the same names are
    reused rather than failing.

.PARAMETER AppId
    Application (client) ID of the Pingferry app registration in Entra ID.

.PARAMETER ServicePrincipalObjectId
    Enterprise application Object ID from Entra ID (Enterprise applications ->
    pingferry -> Overview -> Object ID). Note: different from the App
    registration Object ID.

.PARAMETER Sender
    The single shared mailbox Pingferry is allowed to send as, e.g.
    alerts@yourcompany.com.

.PARAMETER VerifyDeniedMailbox
    Optional second mailbox address (e.g. ceo@yourcompany.com or your own mailbox)
    used to confirm that Exchange refuses sending as any other mailbox.

.PARAMETER LargeAttachments
    Also assign "Application Mail.ReadWrite" on the same scope, so pingferry
    can send mails over about 2.9 MB (up to 35 MB) through a draft in the
    sending mailbox. This lets pingferry read and change mail in that one
    mailbox. Skip it if no device sends large attachments.

.PARAMETER AdminUserPrincipalName
    Optional admin UPN for Connect-ExchangeOnline when not already connected.

.PARAMETER DisplayName
    Display name for the Exchange service principal pointer. Default: pingferry.

.PARAMETER ScopeName
    Name for the Exchange management scope. Default: "pingferry sender".

.PARAMETER AssignmentName
    Name for the management role assignment. Default: "pingferry send as alerts".

.EXAMPLE
    ./Connect-PingferryM365.ps1 `
      -AppId "9a7e0000-0000-0000-0000-000000000000" `
      -ServicePrincipalObjectId "c03b0000-0000-0000-0000-000000000000" `
      -Sender "alerts@yourcompany.com" `
      -VerifyDeniedMailbox "ops@yourcompany.com"
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')]
    [string]$AppId,

    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')]
    [string]$ServicePrincipalObjectId,

    [Parameter(Mandatory)][ValidatePattern('^[^@\s]+@[^@\s]+\.[^@\s]+$')]
    [string]$Sender,

    [ValidatePattern('^[^@\s]+@[^@\s]+\.[^@\s]+$')]
    [string]$VerifyDeniedMailbox,

    [switch]$LargeAttachments,

    [string]$AdminUserPrincipalName,
    [string]$DisplayName = 'pingferry',
    [string]$ScopeName = 'pingferry sender',
    [string]$AssignmentName = 'pingferry send as alerts'
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

if (-not (Get-Module -ListAvailable -Name ExchangeOnlineManagement)) {
    throw 'ExchangeOnlineManagement module not found. Install it once with: Install-Module ExchangeOnlineManagement -Scope CurrentUser'
}

$conn = @(Get-ConnectionInformation -ErrorAction SilentlyContinue | Where-Object { $_.State -eq 'Connected' })
if ($conn.Count -eq 0) {
    Write-Host 'Connecting to Exchange Online...'
    if ($AdminUserPrincipalName) {
        Connect-ExchangeOnline -UserPrincipalName $AdminUserPrincipalName -ShowBanner:$false
    }
    else {
        Connect-ExchangeOnline -ShowBanner:$false
    }
}

$org = Get-OrganizationConfig
if ($org.IsDehydrated) {
    Write-Host 'Tenant has never used custom Exchange settings (IsDehydrated=True). Running Enable-OrganizationCustomization...'
    if ($PSCmdlet.ShouldProcess('Exchange Online organization', 'Enable-OrganizationCustomization')) {
        Enable-OrganizationCustomization
        Write-Host 'Enabled. If the next step fails, wait 5-20 minutes and re-run this script.' -ForegroundColor Yellow
    }
}

# 1. Service principal pointer in Exchange
$existingSp = Get-ServicePrincipal -Identity $AppId -ErrorAction SilentlyContinue
if ($existingSp) {
    Write-Host "Service principal already exists in Exchange ($($existingSp.DisplayName))."
}
elseif ($PSCmdlet.ShouldProcess($AppId, 'New-ServicePrincipal')) {
    New-ServicePrincipal -AppId $AppId -ObjectId $ServicePrincipalObjectId -DisplayName $DisplayName | Out-Null
    Write-Host "Created Exchange service principal '$DisplayName'."
}

# 2. Management scope limited to the one sending mailbox
$filter = "PrimarySmtpAddress -eq '$Sender'"
$existingScope = Get-ManagementScope -Identity $ScopeName -ErrorAction SilentlyContinue
if ($existingScope) {
    Write-Host "Management scope '$ScopeName' already exists (filter: $($existingScope.RecipientFilter))."
}
elseif ($PSCmdlet.ShouldProcess($ScopeName, "New-ManagementScope ($filter)")) {
    New-ManagementScope -Name $ScopeName -RecipientRestrictionFilter $filter | Out-Null
    Write-Host "Created management scope '$ScopeName' for $Sender."
}

# 3. Application Mail.Send role assignment limited to that scope
$existingRole = Get-ManagementRoleAssignment -Identity $AssignmentName -ErrorAction SilentlyContinue
if ($existingRole) {
    Write-Host "Role assignment '$AssignmentName' already exists."
}
elseif ($PSCmdlet.ShouldProcess($AssignmentName, 'New-ManagementRoleAssignment (Application Mail.Send)')) {
    New-ManagementRoleAssignment -Name $AssignmentName -App $AppId -Role 'Application Mail.Send' -CustomResourceScope $ScopeName | Out-Null
    Write-Host "Assigned 'Application Mail.Send' on '$ScopeName'."
}

# 3b. Optional: Application Mail.ReadWrite on the same scope (large attachments)
if ($LargeAttachments) {
    $rwName = 'pingferry drafts in alerts'
    $existingRw = Get-ManagementRoleAssignment -Identity $rwName -ErrorAction SilentlyContinue
    if ($existingRw) {
        Write-Host "Role assignment '$rwName' already exists."
    }
    elseif ($PSCmdlet.ShouldProcess($rwName, 'New-ManagementRoleAssignment (Application Mail.ReadWrite)')) {
        New-ManagementRoleAssignment -Name $rwName -App $AppId -Role 'Application Mail.ReadWrite' -CustomResourceScope $ScopeName | Out-Null
        Write-Host "Assigned 'Application Mail.ReadWrite' on '$ScopeName' (large attachments)."
    }
}

# 4. Immediate verification directly against Exchange (skips the 30-120 min Graph cache)
Write-Host ''
Write-Host "Checking authorization for $Sender (expect InScope = True)..."
$allowResult = @(Test-ServicePrincipalAuthorization -Identity $AppId -Resource $Sender)
$allowResult | Format-Table RoleName, InScope, AllowedResourceScope -AutoSize
$allowOk = @($allowResult | Where-Object { $_.RoleName -eq 'Application Mail.Send' -and $_.InScope -eq $true }).Count -gt 0
if (-not $allowOk) {
    throw "Expected Application Mail.Send InScope=True for $Sender, but Exchange did not report it."
}

if ($VerifyDeniedMailbox) {
    if ($VerifyDeniedMailbox -eq $Sender) {
        Write-Warning 'VerifyDeniedMailbox matches Sender; pass a different mailbox (e.g. ops@ or ceo@) to test isolation.'
    }
    else {
        Write-Host "Checking authorization for $VerifyDeniedMailbox (expect InScope = False)..."
        $denyResult = @(Test-ServicePrincipalAuthorization -Identity $AppId -Resource $VerifyDeniedMailbox)
        $denyResult | Format-Table RoleName, InScope, AllowedResourceScope -AutoSize
        $denyLeak = @($denyResult | Where-Object { $_.RoleName -like 'Application Mail.*' -and $_.InScope -eq $true }).Count -gt 0
        if ($denyLeak) {
            throw "SECURITY PROBLEM: App is InScope=True for $VerifyDeniedMailbox! Remove any tenant-wide Mail.Send or Mail.ReadWrite grant in Entra ID."
        }
    }
}

Write-Host 'Done. Reminder: verify Entra ID -> Enterprise applications -> pingferry -> Permissions is EMPTY.' -ForegroundColor Green
Write-Host 'Exchange caches app permissions for 30 minutes to 2 hours before Graph sendMail accepts the first mail.'
