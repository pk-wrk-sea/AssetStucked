# <img src="branding/Signal-A.svg" width="36" alt=""> AssetStucked 0.10.0

AssetStucked is a Windows x64 desktop app for network inventory, Cisco configuration collection and topology analysis. Import a workbook, collect read-only command output, then review changes against the saved inventory before applying them.

**[Download the Windows installer · 71.86 MB](https://github.com/pk-wrk-sea/AssetStucked/releases/download/v0.10.0/AssetStucked-0.10.0-win-x64.msi)** · [Source ZIP](https://github.com/pk-wrk-sea/AssetStucked/archive/refs/tags/v0.10.0.zip) · [SHA-256](https://github.com/pk-wrk-sea/AssetStucked/releases/download/v0.10.0/SHA256.txt) · [Release notes](https://github.com/pk-wrk-sea/AssetStucked/releases/tag/v0.10.0) · [Verification and limits](docs/RELEASE-0.10.0.md)

Version **0.10.0 Preview** adds workspace presets, target previews, saved failure reasons and a focused topology view. The desktop app runs independently of NetStucked and uses C# and WPF on .NET 10, a WebView2 interface and a bundled Python runtime.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/assets-dark.png">
  <img src="docs/images/assets-light.png" alt="AssetStucked inventory with company and role filters, workbook import and a table of sample devices">
</picture>

*Asset Inventory with sample data. [Light theme](docs/images/assets-light.png) · [Dark theme](docs/images/assets-dark.png)*

## Workspace size

Open **Settings → Workspace size** to change the app zoom and choose Compact or Standard rows. Choose a preset for Compact (90%), Comfortable (100%) or Large (110%). The desktop app remembers both values in the local profile. New profiles start at 90% with Compact rows. The window fits the monitor work area, accounting for the taskbar and display scaling.

| Control | Action |
| --- | --- |
| **−** or **+**, Ctrl and minus or plus | Zoom the workspace from 80% to 150% in 10-point steps |
| Ctrl and mouse wheel | Zoom the workspace outside diagram controls that handle their own zoom |
| Click the percentage or press Ctrl + 0 | Set app zoom to 100% |
| **Restore defaults** | Use 90% zoom and Compact rows |

## Update or install

| Current version | How to get 0.10.0 |
| --- | --- |
| New installation | Download the Windows x64 MSI above. The app requires the Microsoft Edge WebView2 Runtime. |
| 0.9.5 | On the old channel, install 0.9.6 and restart, then select 0.9.8. |
| 0.9.6 or 0.9.7 | Install 0.9.8 on the old channel and restart before checking for 0.10.0. |
| 0.9.8 through 0.9.10 | Open **Updates & Recovery → Check for Updates**, choose **0.10.0** and click **Install selected build**. |

Older in-app update channels require access to the earlier private repository. The public MSI is available directly from this page. The installer is **unsigned**. Compare its SHA-256 with the checksum linked above. In-app installation requires explicit acknowledgement.

```powershell
Get-FileHash .\AssetStucked-0.10.0-win-x64.msi -Algorithm SHA256
```

The app continues to use `%LOCALAPPDATA%\NodeLedger` for existing inventory, settings, captures and history. Keep that folder when upgrading. Back up your data before installing or recovering another version.

### Automatic cache cleanup

Once the installed app loads your inventory after a successful in-app upgrade, it keeps a verified MSI for the version you just left. It removes older installer and helper copies from completed jobs, including the installer for the newly running version. Inventory, saved configurations, backups and logs stay in place. Cleanup waits if a recovery copy cannot be verified. Preparing your next GitHub upgrade may download the currently running version again to provide that copy.

Under **Updates & Recovery → Automatic cache cleanup**, check the retained version and bytes freed. Choose **Use cached build**, review the version and choose **Recover selected build** to prepare the saved installer without GitHub. Installation requires confirmation. Recovering the application does not automatically restore an earlier inventory.

## Tools

| Workspace | What you can do |
| --- | --- |
| Dashboard | Review collection coverage, successes, failures and skipped devices for the OR and PTT company groups. Check failure reasons and open a retry or saved analysis. |
| Assets | Import or export a 27-column inventory workbook, search by column, review duplicate serials and filter by detected device role. |
| Change History | Filter changes by local date, type, source, company and site. Compare field values and restore deleted rows. |
| Batch Ping | Review ready IPs, skipped rows and duplicates, set the request count and export the latest results. |
| Config Collector | Run read-only commands over SSH or Telnet, retry selected failures and save captures. A job accepts up to 1,000 targets with 8 parallel sessions by default and a maximum of 16. |
| Config Analysis | Compare captures, inspect interfaces, VLANs, routes, PoE and hardware, review BPDU Guard evidence and approve inventory changes by field. |
| Site Topology and All Topology | Explore site and cross-site links from saved CDP and routing evidence. Start from a site and its direct neighbors or choose All sites. Select devices and trace paths to inspect the underlying observations. |
| Settings and Updates & Recovery | Change the appearance, check installed storage and manage builds and cached installers. |

## First workflow

1. In **Assets**, choose **Import workbook** and download the template. Fill it in, import it and review duplicate serial numbers.
2. Select devices and open **Config Collector → Review targets**. Review duplicate and skipped rows before starting collection. Shared IPs run once. You can also import saved command transcripts from **Assets**.
3. In **Config Analysis**, compare the current capture with an earlier one. For a single snapshot, **Collect another snapshot** opens the collector for that device and waits for you to start. Check the proposed inventory fields, select the ones to keep and apply them.
4. Open **All Topology** to follow relationships across sites. Missing observations can leave a device unclassified. Inspect the capture and timestamp before acting on a suggested role or path.

Use network jobs only on devices you are authorized to manage. Treat configuration captures as sensitive. Use synthetic or redacted data in issues and tests.

## Build and verification

Use Windows x64 with a .NET 10 SDK, Python 3.11 or newer for build scripts, Node.js 24 with npm, and the WebView2 Runtime. Run from the repository root in PowerShell.

```powershell
npm install
python -B desktop/prepare.py
dotnet tool install wix --version 5.0.2 --tool-path desktop/tools
python -B desktop/build.py LocalBuild
```

The [preparation script](desktop/prepare.py) downloads and verifies the [pinned dependencies](docs/runtime.lock.json) for embedded Python, workbook support and esbuild. The desktop build restores .NET packages and writes a self-contained application under `out/LocalBuild/Portable`, plus the MSI, manifest and checksums in `out/LocalBuild`. Choose a fresh output name on each run. Set `$env:NODELEDGER_STAGE_ONLY = '1'` before building to skip MSI creation.

Run the offline checks against the staged application using its embedded Python interpreter.

```powershell
& .\out\LocalBuild\Portable\Runtime\python.exe -B tests/verify-095.py out/LocalBuild
& .\out\LocalBuild\Portable\Runtime\python.exe -B tests/verify-095-advisor.py out/LocalBuild
```

These tests use synthetic inventory and saved command output. They cover device roles, spreadsheet round trips, inventory review, hardware analysis and BPDU Guard history. See the [0.10.0 verification record](docs/RELEASE-0.10.0.md) for the separate desktop and updater checks. Live device behavior, installation and rollback remain unverified in that release check.

## Historical release notes

| Version | Highlights |
| --- | --- |
| [0.9.10](docs/RELEASE-0.9.10.md) | Automatic cache cleanup and offline recovery |
| [0.9.9](docs/RELEASE-0.9.9.md) | Workspace zoom and compact tables |
| [0.9.8](docs/RELEASE-0.9.8.md) | Signal A branding and public update channel |
| [0.9.7](docs/RELEASE-0.9.7.md) · [0.9.6](docs/RELEASE-0.9.6.md) | Windows product rename and compatibility update |
| [0.9.5](docs/RELEASE-0.9.5.md) · [0.9.4](docs/RELEASE-0.9.4.md) | Role detection, evidence, manual overrides and filters |
| [0.9.3](docs/RELEASE-0.9.3.md) · [0.9.2](docs/RELEASE-0.9.2.md) | Duplicate review and the MA_Vendor workbook column |
| [0.9.1](docs/RELEASE-0.9.1.md) · [0.9.0](docs/RELEASE-0.9.0.md) | Light and dark themes, BPDU Guard Advisor, hardware and batch inventory review |

## Source and release records

- [Application](app) contains the local service, analysis modules and web interface.
- [Windows desktop](desktop) contains the launcher, updater, packaging and dependency preparation.
- [Branding](branding) contains the Signal A vector artwork and icon generation script.
- [Tests](tests) contains versioned regression checks. [Directory.Build.props](Directory.Build.props) sets the application version.
