# August 2026 state cuts

The two validation files preserve exact historical Git blobs. The two readable August 17 files differ from their source blobs only by four removed Markdown trailing-space line breaks, required by CI's `git diff --check`. `live-state-aug17-originals.tar.gz` contains the byte-exact originals; extraction was hash-matched to the source Git blobs. None of these records is current operating authority; use `docs/operations/INDEX.md`, issue #306, and live provider evidence for present-day decisions.

| Source ref | Archived files | Provenance |
| --- | --- | --- |
| `validation/audit-reconciliation-final-20260810` at `79257af4e6a3c94ffb036d0f7d668615a74ec8fe` | `validation-aug10/AUDIT_RECONCILIATION_2026-08-10.md` and `validation-aug10/CONTEXT_BRIDGE_V1.md` | PR #146 merged into this validation branch, **not** `main`. The audit records the historical `c5cac2c62dcaeba2354b1d9cfac45ae384d041b9` production cut and deployment `dpl_DBBBM16D6rheEYC1hrCxrmuAzyTb`. |
| `docs/reconcile-live-state-20260816` at `ea6fc1f22a7036ffa0fdf37260f615609f3b2473` | `live-state-aug17/DOC_ALIGNMENT_2026-08-17.md` and `live-state-aug17/LAST_KNOWN_STATE.md` | August 17 evidence cut for `a32a0a01c8198477d542e201889f80d21a13573f` and deployment `dpl_EF3RTXT7XfxS7nGTAz8jb187PT31`; later alignment and recovery documents supersede its current-state claims. |

The two source refs were divergent from current `main`; their historical Preview or CI results apply only to their original trees. No certification, Owner approval, or current provider health is inferred from this archive.
