# NodeLedger 0.9.1 Preview

## Approved scope
Bring older menus into the 0.9.0 workspace theme. Use the same display preference for all views and retain the established private preview release channel.

## Implementation
- Shared control, menu and table colors, navigation and mode icons, dialog surfaces, compact layouts and settings previews. WebView2 forwards only the selected display mode to the native window to harmonize its theme.
- The All assets company filter clears a company selection. Data Changed summaries count the entire available event log. Ping and collection summaries count all result rows for the completed job, regardless of the current filter.
- Existing snapshot, inventory and settings formats are unchanged. No device commands or authentication behavior changed.

## Verification
- PASS on the staged Windows WebView2 client for all nine menu paths in light and dark modes. Dark viewport checks at 890 and 520 CSS pixels allowed horizontal scrolling inside tables without document overflow. Used isolated profiles and synthetic fixtures.
- PASS on column configuration, company filtering, target review, import, protected backups from v0.9.0, 1,000-row archive regression, BPDU history, asset updates, stack detail and configuration preview. Primary and backup credential inputs stayed aligned in Collector and Retry.
- PASS for topology layout and in-app full screen, route trace and evidence inspection.
- NOT TESTED for running Setup, rollback, manual multi-monitor DPI changes or live network devices.


## Publication

Published v0.9.1 Preview to the existing private release repository. All 2,893 files extracted from the MSI matched the staged portable build. Verified sizes and digests of the MSI, checksum and manifest both before and after publication. The v0.9.0 updater in an isolated Windows profile recognized v0.9.1 as an update and staged the unsigned 71,714,131-byte installer from the local manifest and GitHub. The SHA-256 digest matched b24d2ba7c00221301105a9a093552c49f900b55aeb4f5866c6ba11c6131c1cf5. Test copies were discarded without running Setup.
