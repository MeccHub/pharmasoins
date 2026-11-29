# Test the private PharmaSoins dashboard

Run this on the computer hosting the private test checkout. Use fictional information for every field.

## Start

From the checkout in PowerShell, install dependencies with `npm.cmd ci` once. Choose a private passphrase of at least 16 characters when prompted. It protects the local instance and is never sent as a phone code.

```powershell
$founderDashboardSecret = Read-Host 'Choose a passphrase for this local test' -AsSecureString
try {
    $env:PHARMASOINS_FOUNDER_PASSPHRASE = [System.Net.NetworkCredential]::new('', $founderDashboardSecret).Password
    node scripts/founder-dashboard.mjs
} finally {
    Remove-Item Env:PHARMASOINS_FOUNDER_PASSPHRASE -ErrorAction SilentlyContinue
    $founderDashboardSecret.Dispose()
}
```

## Walk through a request

1. Open [Formulaire](http://127.0.0.1:27976/preparation.html). At the browser prompt, enter `founder` and the passphrase you just chose. Fill the form with fictional information and create a code.
2. Copy the code from the end of the generated link after `?r=`.
3. Open [Tableau](http://127.0.0.1:27976/tableau.html) and enter `514-111-1111`. No phone code is needed.
4. Open **Ajouter une demande**, paste the code, accept the terms and attach it. Open the request to see the form and save a new status.
5. Open [Mes demandes](http://127.0.0.1:27976/demandes.html) in the same browser to see the dated status.

## Stop

Use `Ctrl+C` in PowerShell, then close the browser session. The in-memory requests are cleared when the server stops.
