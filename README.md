# <img src="branding/Signal-A.svg" width="36" alt=""> AssetStucked 0.9.8

AssetStucked is a Windows x64 desktop app for network inventory, Cisco configuration collection and topology analysis. Import a workbook, collect read-only command output, then review changes against the saved inventory before applying them.

**[Download the Windows installer · 71.87 MB](https://github.com/pk-wrk-sea/AssetStucked/releases/download/v0.9.8/AssetStucked-0.9.8-win-x64.msi)** · [Source ZIP from main](https://github.com/pk-wrk-sea/AssetStucked/archive/refs/heads/main.zip) · [SHA-256](https://github.com/pk-wrk-sea/AssetStucked/releases/download/v0.9.8/SHA256.txt) · [Release notes](https://github.com/pk-wrk-sea/AssetStucked/releases/tag/v0.9.8) · [Verification and limits](docs/RELEASE-0.9.8.md)

Version **0.9.8 Preview** introduces the Signal A icon and public GitHub updates. The desktop app uses C# and WPF on .NET 10, a WebView2 interface and a bundled Python runtime. It runs independently of NetStucked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/assets-dark.png">
  <img src="docs/images/assets-light.png" alt="AssetStucked inventory with company and role filters, workbook import and a table of sample devices">
</picture>

*Asset Inventory with sample data. [Light theme](docs/images/assets-light.png) · [Dark theme](docs/images/assets-dark.png)*

## Update or install

| Current version | How to get 0.9.8 |
| --- | --- |
| New installation | Download the Windows x64 MSI above. The app requires the Microsoft Edge WebView2 Runtime. |
| 0.9.5 | Use the previous update channel to install 0.9.6 first. Restart, check again and select 0.9.8. You can skip 0.9.7. |
| 0.9.6 or 0.9.7 | Open **Updates & Recovery → Check for Updates**, choose **0.9.8** and click **Install selected build**. |
| 0.9.8 or later | Use **Updates & Recovery** to check [public releases](https://github.com/pk-wrk-sea/AssetStucked/releases) without signing in to GitHub. |

Older in-app update channels require access to the earlier private repository. The public MSI is available directly from this page. The installer is **unsigned**. Compare its SHA-256 with the checksum linked above. In-app installation requires explicit acknowledgement.

```powershell
Get-FileHash .\AssetStucked-0.9.8-win-x64.msi -Algorithm SHA256
```

The app continues to use `%LOCALAPPDATA%\NodeLedger` for existing inventory, settings, captures and history. Keep that folder when upgrading. Back up your data before installing or recovering another version.

## Tools

| Workspace | What you can do |
| --- | --- |
| Dashboard | Review collection coverage, successes, failures and skipped devices for the OR and PTT company groups. |
| Assets | Import or export a 27-column inventory workbook, search by column, review duplicate serials and filter by detected device role. |
| Data Changed | Inspect additions, edits and deletions, and restore deleted rows. |
| Batch Ping | Select targets, set the ICMP request count and export the latest results. |
| Config Collector | Run read-only commands over SSH or Telnet, retry selected failures and save captures. A job accepts up to 1,000 targets with 8 parallel sessions by default and a maximum of 16. |
| Config Analysis | Compare captures, inspect interfaces, VLANs, routes, PoE and hardware, review BPDU Guard evidence and approve inventory changes by field. |
| Site Topology and All Topology | Explore site and cross-site links from saved CDP and routing evidence. Select devices and trace paths to inspect the underlying observations. |
| Settings and Updates & Recovery | Change the appearance, check installed storage and manage builds and cached installers. |

## First workflow

1. In **Assets**, choose **Import workbook** and download the template. Fill it in, import it and review duplicate serial numbers.
2. Select devices and open **Config Collector → Review targets**. Confirm the scope before starting collection. You can also import saved command transcripts from **Assets**.
3. In **Config Analysis**, compare the current capture with an earlier one. Check the proposed inventory fields, select the ones to keep and apply them.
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

These tests use synthetic inventory and saved command output. They cover device roles, spreadsheet round trips, inventory review, hardware analysis and BPDU Guard history. See the [0.9.8 verification record](docs/RELEASE-0.9.8.md) for the separate desktop and updater checks. Live device behavior, installation and rollback remain unverified in that release check.

## Historical release notes

| Version | Highlights |
| --- | --- |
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

**For the 0.9.8 source, clone the `main` branch.** The original `v0.9.8` release tag predates publication of the source tree. Its automatically generated source archives contain the initial README. The installer and checksum remain attached to that release.
