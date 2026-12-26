# AssetStucked 0.9.10 Preview

Windows x64 MSI, 71,866,043 bytes. The installer is unsigned.

SHA-256 `2ff1eb071836f36acb9e2dca3f431a8c17daacbf1caecaa45896ec55f50e54d2`

## Automatic cleanup and recovery

- The installed desktop app waits for the workspace to load and the installer helper to finish. The successful update receipt, installed executable and running version must agree. A failure, cancelled operation, pending Windows restart, reinstall or downgrade does not trigger cleanup.
- For upgrades from 0.9.8 and 0.9.9, the app reads the previous version from the backup folder recorded by the old updater and checks the cached package against the published release digest. New helpers record the previous version and available installer metadata directly.
- Verify the previous package before recording it in the local rollback index. Keep that file during automatic and manual cache cleanup. Automatic cleanup removes recognized MSI and updater helper copies in completed job directories, including the newly installed package. Locked entries can be retried at startup. Partial downloads, newer files, links, unrelated files, logs and user data are excluded.
- Without a verified recovery copy the app skips pruning. Preparing a future GitHub upgrade may require a second installer download for the currently running build.
- **Use cached build** selects a local recovery package. The app checks its size, hash, product, version and Windows trust again during preparation. The normal confirmation and unsigned installer acknowledgement still apply. No automatic installation or inventory rollback is added.

## Verification before publication

- Isolated Windows cache checks in [CacheChecks](../tests/UpdateCache/Program.cs) used the published 0.9.9 MSI and synthetic job folders. Success, failure, version mismatches, file locks, retries, duplicate packages, user data exclusions, manual cleanup protection, offline staging, discard and corruption rejection passed.
- The packaged WebView2 desktop opened all nine menus in Light and Dark with an isolated test profile. The recovery control was checked with and without sample cache metadata. Synthetic inventory and advisor regressions passed.
- [Package checks](../tests/verify-0910-package.py) compared 2,899 payload files and checked the Windows identity, icons, update channel, privacy exclusions and installer digest.
- The [0.9.9 desktop updater](../tests/verify-0910.cjs) found, staged, verified and discarded 0.9.10 from the local manifest in a temporary profile.
- Windows Setup, a real upgrade or downgrade, deletion in a user's profile and live network devices were not exercised.
