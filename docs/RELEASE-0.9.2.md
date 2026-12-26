# AssetStucked 0.9.2 Preview

## Inventory
- Added MA_Vendor at AA after Software_Image. The field is optional in both XLSX and UTF-8 CSV imports. Template, full list and selected exports share a single 27-column schema. Manual asset entry and the additional fields in Import from Config support vendor input.
- Removed the exact obsolete fields Location and ฟหกฟหกฟหก from the field definitions and from active and recoverable records. Site, Location(Thai), other custom data and audit history are preserved. Before replacing an existing inventory on migration, the app verifies a local byte-for-byte backup in InventoryBackups and checks that the source has not changed.
- Full saved layouts receive the new field immediately after Software_Image. Saved subsets keep their selection. Reset restores the default columns.

## Verification
- PASS on the packaged backend for workbook and CSV scenarios including prior 26-column files, Thai values, leading zeroes, duplicate headers, text cells, round trips, edit, deletion and restore. Verified migration on a temporary local copy of the existing profile, unchanged retained fields and history, one verified backup on repeat launch, and safe failure if the backup directory is unavailable.
- PASS on the staged Windows WebView2 client for default columns, saved visibility and reordered layout upgrade, reset, manual add, configuration imports, protected archive, history, advisor and bulk review. Regression tests included 1,000 synthetic records.
- PASS for MSI extraction and comparison of all 2,893 files with the staged payload, manifest and SHA-256 verification. The previous Windows updater staged the unsigned package from a local manifest in an isolated profile.
- NOT TESTED for executing Windows Setup, rollback or live devices. No device connections were made.

## Publication
Published v0.9.2 Preview on the private update channel. The MSI, manifest and checksum matched the GitHub sizes and SHA-256 digests before and after publication. PASS using the v0.9.1 desktop updater in an isolated Windows profile to check GitHub and stage the 71,726,419-byte MSI. SHA-256 was 7a9d04ced95bde2239dc9466dc68d4a67ab6dd5d378cbb3a3340f259cb7d9c20. The staged test copy was discarded without starting Setup. The installed inventory will migrate on first launch of 0.9.2.
