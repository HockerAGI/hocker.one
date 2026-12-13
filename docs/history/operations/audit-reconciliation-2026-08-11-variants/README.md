# August 2026 audit variants

These are historical source blobs, not current operating state or release approval. The later reconciliation at `docs/history/operations/AUDIT_RECONCILIATION_2026-08-11.md` and the current sources indexed by `docs/operations/INDEX.md` take precedence. The six files below were copied byte-for-byte from the named Git refs; their Git blob IDs were verified before this archive was proposed.

| Source ref (tip SHA) | Files retained here | Historical production cut |
| --- | --- | --- |
| `validation/audit-reconciliation-final-v2-20260811` (`5dc2de72ac94e9ff7d34550c13906f264b9692de`) | `validation-v2-aug10/` audit and Context Bridge | `c5cac2c62dcaeba2354b1d9cfac45ae384d041b9`, deployment `dpl_DBBBM16D6rheEYC1hrCxrmuAzyTb` |
| `docs/audit-reconciliation-final-v3-20260811` (`1b67124724e3a28434e0f7c9b80432869e610bff`) | `docs-v3-aug10/` audit; Context Bridge blob equals the first row | `f4cb9c403254d71feebf84a27200b6b55741d193`, deployment `dpl_HF8jTJARGBNJ5y9nwgUqSy6PyJvF` |
| `validation/audit-reconciliation-final-20260811` (`9220f92916b74dcfeae729d9b5c06abda60df706`) | `validation-final-aug11/` audit and Context Bridge | `f4cb9c403254d71feebf84a27200b6b55741d193`, deployment `dpl_HF8jTJARGBNJ5y9nwgUqSy6PyJvF` |
| `docs/audit-reconciliation-final-20260811` (`d124de0e8fe117b458e2caa932240b41ad3c3f52`) | `docs-final-aug11/` audit; Context Bridge blob equals the third row | `2476e7e10c6d3e76f97bf7a8075e9a028c564bec`, deployment `dpl_2HZsbNiS5Mk117bTNmUPiQvzXgJQ` |

PRs #151 and #157 merged **into validation branches**, not `main`. PRs #153 and #155 closed without merging to `main`; #156 and #158 also targeted validation branches. Their checks and Previews only describe those exact historical trees. No AGI certification, Owner approval, current Supabase state, or current production readiness is inferred from this archive.
