# AssetStucked 0.9.8 Preview

## Scope and changelog

- Independent source tree with local packaging, UI, collector, build tools, test fixtures and version control. No dependency on a NetStucked checkout. Keep legacy profile and MSI upgrade recognition intact.
- Use Signal A for the sidebar, launcher, helper, shortcut and installed application icon. Keep a vector master and ten Windows icon sizes.
- Read the public pk-wrk-sea/AssetStucked release list without signing in. Remove GitHub credential prompts, token handling and credential manager access from this updater. Keep existing download host checks, byte count, SHA-256, MSI product checks and unsigned-installer acknowledgement.
- Distribute compiled CPython modules and minified web assets. Client logic is inspectable.

## Verification

- PASS independent x64 build and package. All 2,898 files in the MSI match the staged application. Verified MSI identity, shortcut, executable logo resources, destination repository and absence of user profile paths, app Python sources and database files in the release payload.
- PASS isolated native application, nine screens in light and dark, logo visible in sidebar and report names. Synthetic import, duplicates, stack choice, saved analysis, hardware, BPDU Advisor, roles, history and inventory update checks passed.
- PASS both releases published with identical MSI, manifest and checksums. The public repository contained only a README at release time. Source was added later on main. Confirmed all three downloadable assets.
- PASS actual GitHub checks, downloads and staging through isolated native updaters, without Setup. The installed baseline remained 0.9.5. A staging check from 0.9.8 against the same release exercises public access, not a future upgrade.

- v0.9.5 to v0.9.6 via private NodeLedger, 71,661,112 bytes verified.
- v0.9.6 to v0.9.8 via private NodeLedger, 71,870,096 bytes verified.
- v0.9.7 to v0.9.8 via private NodeLedger, 71,870,096 bytes verified.
- v0.9.8 to v0.9.8 via public AssetStucked, 71,870,096 bytes verified.

- NOT TESTED actual installation, post-install restart, rollback, physical taskbar cache or live devices.

## Release

Windows x64, unsigned, 71,870,096 bytes. SHA-256 1953ad25f73e40cd1cea409d6f92f0223d0d69a7c6827e991bc5f59e25fb3ca9.

- https://github.com/pk-wrk-sea/AssetStucked/releases/tag/v0.9.8 (2026-12-26T07:49:41Z)
- v0.9.8 on the earlier private channel (2026-12-26T07:49:43Z)
