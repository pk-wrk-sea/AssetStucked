# AssetStucked 0.9.9 Preview

## Changes

- Fit the window to the monitor work area at startup and limit oversized windows after DPI changes or restore. Retain Windows PerMonitorV2 handling.
- Add app zoom to the top bar and Settings, with 80–150% limits, 10-point increments, Ctrl plus/minus/0 and Ctrl + wheel. The diagram wheel handler keeps priority when it consumes the event.
- Default to 90% zoom and Compact density. Save desktop choices in display.json in the current profile, separately from inventory. Settings offers Standard rows and a restore-defaults action.
- Use the selected row height for virtual table ranges, spacer heights and visible rows on resize. Keep the table actions and filters accessible at narrow widths.

## Verification

- PASS Windows x64 build, embedded offline inventory and analysis tests, and nine WebView2 screens in Light and Dark mode in isolated profiles.
- PASS toolbar, shortcuts, wheel, zoom limits, 100% reset, defaults and restart at 110% with Standard density. Checked the end and mid-scroll position of a synthetic 1,000-row inventory with All selected.
- PASS responsive emulation at seven viewport sizes from 324 × 260 to 1920 × 1080. Zoom controls remained in view with no page-wide horizontal overflow on the Assets page.
- PASS default view comparison with 20 synthetic assets in the same 1280 × 850 desktop window. The previous release showed 7 full rows and this release showed 15. Columns, grouping, content and screen dimensions affect these counts.
- PASS MSI manifest, product, shortcut, launcher resources and comparison with 2,899 staged files. Previous 0.9.8 updater verified the staged installer from a local catalog.
- NOT TESTED physical monitor changes at different DPI settings, live network devices, installation or rollback. No Setup was launched.

## Distribution

Windows x64 preview, unsigned. Installer size 71,886,521 bytes. SHA-256 `f534db81a4fb1ea892bacb6494bbb0627913b5a5b3c693daeeaf79ca4b77cd01`.
