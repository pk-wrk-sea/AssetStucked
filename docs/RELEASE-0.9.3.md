# AssetStucked 0.9.3 Preview

## Duplicate Serial Manager
- Select assets and check duplicate serials across that selection. Empty serials and common placeholders are ignored. Matching trims spaces and ignores case. Auto Select marks every extra row in all groups including conflicts. Filtering the preview only changes what is displayed.
- A prefers saved configuration or a matching collection success, number of populated fields excluding No, successful current Ping result, most recent inventory edit and original inventory order. C uses recorded workbook or configuration import events, then the order of records within that import. Without an import event it falls back to A. Each group can be changed manually before review.
- Only empty fields are filled from marked rows in the chosen order. Row numbers and serials are retained. Nonblank conflicts keep the value of the chosen row. Config and Ping history stay on their original IDs. The review flags how many rows with configs will move.
- The backend validates selection membership, duplicate group, revision and review token. A byte-verified inventory backup precedes one atomic update. Removed rows can be restored in Data Changed. Restoring a row does not revert the fields filled in the kept record. Installing the version does not apply any merge.

## QA
- PASS on the staged Windows client using isolated profiles for both policies and themes, manual override, multi-page auto selection, search, compare, back, confirmation, persistence, archive and audit filtering. The larger test used 1,130 synthetic pairs. The first UI trial exposed a missing dialog function. Corrected and reran both sizes on the final payload.
- PASS for multiway groups, ranking and fallback, invalid members, missing keepers, replay and stale revision rejection, failed backup, externally changed inventory, recovery, and a temporary-copy migration test without writing to the installed profile.
- PASS for the 27-column spreadsheet, configuration import, protected archive and hardware review regression tests. No live device tests or Setup execution.

## Publication
Published v0.9.3 Preview on the private update channel. Verified all 2,895 MSI files against the staged build and verified GitHub digests and sizes for all three release assets before and after publication. PASS using the v0.9.2 updater in isolated profiles to stage from both the local catalog and GitHub. The unsigned 71,742,922-byte MSI had SHA-256 aa42282717443369cfa1b9c1e2c50ba99da17b3e59a1650ed49bd18823e21749. Discarded the staged test downloads without starting Setup.
