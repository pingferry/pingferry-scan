# pingferry setup script for Microsoft 365

`Connect-PingferryM365.ps1` is the script from step 5 of the [pingferry setup guide](https://pingferry.com/docs/m365-setup/). Unlike the readiness scan, it **changes** your Exchange Online settings. It:

1. creates the Exchange service principal for your pingferry app registration;
2. creates a management scope that contains only your alerts mailbox;
3. gives the app "Application Mail.Send" for that scope only;
4. checks that sending as the alerts mailbox is allowed and that sending as any other mailbox is refused.

It never grants permission to read mail. It is safe to run twice, and `-WhatIf` shows what it would do without changing anything.

This file is identical to the copy served at `https://pingferry.com/docs/Connect-PingferryM365.ps1`. The setup guide shows its SHA-256. To compare:

```powershell
Get-FileHash ./Connect-PingferryM365.ps1 -Algorithm SHA256
```
