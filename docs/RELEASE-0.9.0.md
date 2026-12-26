# NodeLedger 0.9.0 Preview

## Scope and implementation

- The approved release combines the 0.8.2 proposals in 0.9.0. Light and dark palettes, matching primary and backup inputs in Config Collector and Retry.
- Config Analysis now includes a conservative BPDU Guard Advisor with per-interface history, Hardware Inventory and Bulk inventory review. Reports support CSV in UTF-8 with a BOM. Only selected recommended ports on one device can produce a reviewed clipboard or text snippet. No switch configuration is sent.
- The default read-only command set grows from 14 to 24. Previously customized sets are retained. Use Analysis commands appends missing commands up to the existing 32-command limit. Missing counters, neighbors, operating modes and partial evidence can prevent recommendations.
- Analysis uses the latest saved snapshot at a matching inventory IP, compares up to five snapshots and caches derived facts encrypted with Windows DPAPI in insights.sqlite3. A Stack candidate is not a live readiness assertion. Hardware components remain separate from Inventory. Review missing members before adding them.
- Review the current successful collection from Collection results or open Bulk inventory review for saved data. Identity changes require individual selection or a separate review when ambiguous. The confirmation includes selections outside filters. The app validates inventory revision and capture freshness, writes the batch once and records Data Changed history per asset.

## QA

- PASS on isolated Windows profiles for Python advisor, counter reset, uncertain evidence, stack and component parsing, changed capture, stale inventory and batch updates. PASS for Cisco evidence regression, 1,000-record import and recovery, and reading a protected v0.8.1 fixture with the new runtime.
- PASS in native WebView2 for primary and backup alignment, dark and light screens, filtered CSV content and BOM, configuration preview, member tree and addition, batch apply, collection-scoped review and existing imports. CSV content was intercepted before the native Save dialog.
- PASS for all 2,892 extracted installer payload files and the v0.8.1 local update staging check. MSI 71,722,262 bytes. SHA-256 695f5d61e313b9b532f958ba4af579e6768de97fc0cd126dc3f75d5eca0e6df8.
- NOT TESTED for Setup, device connections, physical mixed-DPI displays, native Save dialog completion or rollback. No production device was modified.


## Publication

Published v0.9.0 Preview through the existing private GitHub release channel. Verified the installer, release JSON and checksum sizes and SHA-256 digests before and after publishing. The isolated Windows v0.8.1 client discovered the release as Update, downloaded the exact 71,722,262-byte unsigned MSI and validated SHA-256, then discarded the staged copy without executing Setup.
