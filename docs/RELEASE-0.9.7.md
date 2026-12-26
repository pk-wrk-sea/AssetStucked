# AssetStucked 0.9.7 Preview

## Scope and changelog

Rename the Windows application, installer, launcher, installation folder and publisher metadata to AssetStucked. Keep the same MSI upgrade family and preserve legacy app data and the original GitHub update channel. New installs can start with v0.9.7. Use AssetStucked for the window, sidebar, import feedback and export filenames. Artwork proposals are for review only. Keep the existing icon and the NodeLedger user data folder. No change to role classification or inventory schema.

## Verification

- PASS packaged application in an isolated profile. Checked nine pages in both themes, title, menu, home navigation and workbook filenames.
- PASS SHA-256, manifest and MSI size, product identity, upgrade code, shortcut and byte comparison of all 2897 files with the staged build. The previous packaged updater found and staged the local build. The installer is unsigned.
- PASS embedded Python regression tests on isolated sample data including spreadsheets, inventory, roles, captures and backup import. PASS isolated transcript import and local staging of the older v0.9.5 installer without execution.
- NOT TESTED Windows installation, restart after install, rollback and operation with live devices. No Setup was run.

## Installer

- 71,677,502 bytes
- SHA-256 b34b80088926df4f54b9d3a24eddd08875423d1fee40e52dd4d0e75c92f5b9c7

## Publication

- Published v0.9.7 on the earlier private channel at 2026-12-26T07:37:37Z. Private preview with three verified assets.
- PASS packaged v0.9.6 recognized v0.9.7 as Update from GitHub after both releases were published. Downloaded with the in-app updater, validated size and SHA-256 against the local package and discarded staging in a test profile without starting Setup.
