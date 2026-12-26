# AssetStucked 0.9.5 Preview

## Approved scope and change log

- Separate Site Core from Dedicated Core. Require an active Layer 3 interface, routing evidence, a gateway reference or active virtual gateway and distinct downstream switches for Site Core. Dedicated Core uses observed routing adjacencies on separate active links toward distribution branches with independent access groups. Counts alone do not establish a tier. No hostname or port-description classification.
- Distribution requires a distinct upstream direction and at least two downstream access peers. Transit identifies a single upstream and single downstream switch. Access requires client and uplink evidence. Indeterminate switches stay unclassified. Incomplete evidence is distinct from conflicting observations.
- Classify hardware families including Meraki and Cisco VG. On routers the voice check uses voice-port plus POTS evidence. A model alone does not verify current voice service. Retain component rows in Inventory and exclude them from network dashboard and topology counts.
- Role evidence, per-asset manual lock and unlock, automatic assessment alongside the manual role. Locks are local to the Windows profile in role-overrides.sqlite3. Inventory revision and analysis time guard edits. Existing captures and the 27-field workbook are unchanged. Share effective roles across tables, reviews, topology and the current assessment in Config Analysis. Excel includes lock time, automatic assessment and gateway evidence.
- Add 13 optional commands including voice port and dial-peer summaries. Use Analysis commands restores the 37-command preset. User drafts are retained except for exact historical default sets. Raise command count limit to 64, retaining read-only command validation.

## Verification

- PASS embedded Python tests on synthetic records for hierarchy, Meraki conflict, unknown cases, voice hardware and port/peer evidence, default command validation, override persistence across restart and new captures, site and all-topology exclusion, stale export rejection, spreadsheet round trips, backup and restore, duplicates, transcript import, hardware, advisor history and bulk review.
- PASS isolated native WebView2 tests for locks, filters and scope reviews, Site Topology and All Topology trace, dashboard exclusion, Config Analysis, 37 defaults, collection and retry fields, theme, import, CSV and Excel. An optional browser favicon request returned HTTP 404 on loopback. No test depended on the favicon.
- PASS local preflight and byte-for-byte match of 2,897 MSI files against staged payload. The previous packaged application recognized the local catalog and staged the unsigned MSI without launching Setup. Size 71,759,422 bytes. SHA-256 5261afa9f5b567ed28cfdc5a7daa91e9031e3c50d32e46546288297606651a5f.
- NOT TESTED live network access, full physical topology accuracy, telephony service status, Windows installation or rollback.


## Publication

Published v0.9.5 Preview to the private NodeLedger release channel. GitHub digests and sizes matched for the MSI, manifest and SHA256.txt. PASS using v0.9.4 to check the actual GitHub catalog and stage the release, verify size and SHA-256 and discard the download. No Setup launched.
