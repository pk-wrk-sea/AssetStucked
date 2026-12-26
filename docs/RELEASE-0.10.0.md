# AssetStucked 0.10.0 Preview

Windows x64 MSI, 71,861,947 bytes. The installer is unsigned.

SHA-256 `3573616d3355ad66533d874968497eca29dd00a4aa7cdd53e19e6c46620030ef`

## Workspace changes

1. **Settings** keeps 90% Compact as the default. Comfortable sets 100% Standard and Large sets 110% Standard. Individual zoom and density controls remain available.
2. **Assets** groups search and filters, table controls, and workbook import and export. Existing icon labels, confirmation before deletion and recovery remain in place.
3. **Batch Ping and Config Collector** show selected rows, usable IPs, repeated rows, skipped rows and reasons, selection filters and effective maximum parallelism before a job starts. The preview uses the same address checks as the job. It sends no probes.
4. **Dashboard** highlights the active filter and shows the last failure reason recorded by this version. Older attempts without a stored reason show an unavailable message. Retry opens the selected device in Collector. View Analysis requires a saved snapshot for that asset and IP.
5. **Config Collector** explains when the optional backup login is used. Save stores a username. Passwords stay out of saved preferences. Command additions preserve existing lines. History and defaults replace the local draft.
6. **Config Analysis** offers Collect another snapshot when Compare has one capture. The user reviews the preselected target before starting.
7. **All Topology** opens on the inventory site filter, the site remembered in this session or the site with the most distinct recorded neighbors. It shows direct neighbors first. All sites restores the full graph. Trace path still checks the full evidence for enabled protocols. Hover over a link for reported interfaces.
8. **Change History** replaces Data Changed. Filter by inclusive local dates, source, change type, company and site. Older records use the current asset location when the original location is unavailable. Deleted assets and Before/After remain available.

## Verification before publication

- The [workspace fixtures](../tests/verify-0100-workspace.py) check legacy SQLite migration, stored failure details, history filtering and 1,000 duplicate or distinct rows. The previous updater cache tests and offline role, workbook, advisor and hardware checks passed.
- The [desktop checks](../tests/verify-0100.cjs) opened all nine menus in both themes and exercised the shortcuts in isolated WebView2 profiles. A separate display check verified zoom controls, density, 90% Compact startup and scroll position with 1,000 synthetic rows.
- [Package verification](../tests/verify-0100-package.py) compared 2,899 files to the packaged payload and checked the installer digest, branding, public channel and privacy exclusions.
- The 0.9.10 desktop updater staged, verified and discarded this version using the local release manifest. Windows Setup, an actual downgrade, live device collection and physical multi-monitor DPI were not exercised.
