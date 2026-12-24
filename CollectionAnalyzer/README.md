# CollectionAnalyzer

Run from the repository root with .NET 10 SDK and PowerShell 7. The analyzer is independent of the website and uses its own desktop registration. It runs one offline Playwright Chromium process for local image decoding and executes the reader's page detection and layout scripts.

## One-time setup

Register an application in Microsoft Entra supporting **Personal Microsoft accounts only**. Under Authentication, add **Mobile and desktop applications** with redirect URI `http://localhost`. Under Microsoft Graph delegated permissions keep **Files.Read**. Remove any unnecessary default User.Read permission. No secret, API backend, SPA redirect or device-code flow is needed. Sign-in uses the system browser and an in-memory MSAL cache.

```powershell
dotnet build CollectionAnalyzer
pwsh -NoProfile -File ./CollectionAnalyzer/bin/Debug/net10.0/playwright.ps1 install --only-shell chromium
dotnet run --project CollectionAnalyzer -- --self-test
```

Repeat the browser installation after a Playwright upgrade. Self-tests use only generated data. See [MSAL desktop redirects](https://learn.microsoft.com/en-us/entra/msal/dotnet/how-to/default-reply-uri), [Graph folder listing](https://learn.microsoft.com/en-us/graph/api/driveitem-list-children?view=graph-rest-1.0) and [Playwright browser installation](https://playwright.dev/dotnet/docs/browsers).

## Run

```powershell
$env:SPINNERRACK_CLIENT_ID = Read-Host "Application (client) ID"
$env:SPINNERRACK_ROOT = Read-Host "Folder path relative to OneDrive, or / for the drive root"
$env:SPINNERRACK_OUTPUT = Join-Path $HOME 'SpinnerRackReports'
dotnet run --project CollectionAnalyzer -- --limit 10
dotnet run --project CollectionAnalyzer
```

Use forward slashes. Options `--root` and `--output` override environment values. Choose private local storage outside any synced folder.

With `--limit 10`, discovery stops at the tenth distinct CBZ or CBR, even mid-page. Limited runs visit folders breadth-first with Graph entries ordered by name, then analyze the discovered set in natural path order. If fewer exist, all are analyzed. Without a limit, discovery walks the entire tree.

A limited resume or retry counts cached archives toward the limit and rebuilds CSVs for that selection only. Checkpoints outside the selection remain available to a later unrestricted `--resume`.

Each ordinary invocation starts a fresh timestamped run. Ctrl+C pauses. Use `--resume` for the latest run in the same output directory, account and remote root, or `--retry-failed` to also reprocess errors. Repeat `--limit 10` to stay within a pilot. Omitting it resumes into the full collection.

Under the output directory (default `~/SpinnerRackReports`), each account/root hash and run folder contains Archives.csv, Files.csv and a private .collection-analyzer directory. Keep these together. One atomic JSON record per archive lets resume rebuild both CSVs after a crash, skip matching IDs/versions and omit removed items. Close CSV viewers before resuming. Start a fresh run after changing classification rules.

Join by ArchiveId. EntryIndex is one-based archive order. File rows use natural path order. Supported means the entry passes the reader's JPEG path filter. Other recognized image extensions are inventory only. Compatibility also requires readable supported images. A failed supported image leaves the total and subsequent unknown positions blank. DPI is embedded JFIF, EXIF or PNG density when available. Use Excel **Data > From Text/CSV** and import identifiers and paths as text to preserve literal values, including filenames beginning with formula characters.

Exit codes: 0 completed, 1 item failures, 2 fatal error, 130 paused.
