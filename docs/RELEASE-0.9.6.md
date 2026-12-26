# AssetStucked 0.9.6 Preview

## Scope and changelog

Compatibility update for users of v0.9.5 and earlier. Keep the original NodeLedger MSI identity, install directory and launcher for one release. Use the AssetStucked name in the application, reports and Start menu. Accept the new installer, launcher and recovery identities only for the applicable versions. Use AssetStucked for the window, sidebar, import feedback and export filenames. Artwork proposals are for review only. Keep the existing icon and the NodeLedger user data folder. No change to role classification or inventory schema.

## Verification

- PASS packaged application in an isolated profile. Checked nine pages in both themes, title, menu, home navigation and workbook filenames.
- PASS SHA-256, manifest and MSI size, product identity, upgrade code, shortcut and byte comparison of all 2897 files with the staged build. The previous packaged updater found and staged the local build. The installer is unsigned.
- Check for updates again after restarting to get v0.9.7.
- NOT TESTED Windows installation, restart after install, rollback and operation with live devices. No Setup was run.

## Installer

- 71,661,112 bytes
- SHA-256 03982fed9bb61862727700d67588d5bdecdb09de0c27dfbba73d98bb49656122

## Publication

- Published v0.9.6 on the earlier private channel at 2026-12-26T07:37:35Z. Private preview with three verified assets.
- PASS packaged v0.9.5 recognized v0.9.6 as Update from GitHub after both releases were published. Downloaded with the in-app updater, validated size and SHA-256 against the local package and discarded staging in a test profile without starting Setup.
