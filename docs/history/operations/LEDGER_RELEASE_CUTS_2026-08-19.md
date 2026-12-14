# August 19-20 ledger release cuts

Status: historical evidence summary, not current production or provider authority. The original patches and commit trees remain in closed, unmerged [PR #240](https://github.com/HockerAGI/hocker.one/pull/240) and [PR #255](https://github.com/HockerAGI/hocker.one/pull/255). Re-query issue #306, current `main`, and providers before action.

## Hocker One release chain

Source: `audit/ledger-reconcile-20260819-0154` at `2103861fcb73909ca96ac37dec3bf1353a55189b`, especially its ledger cut at 2026-08-19 01:54 PDT.

- PR #230 candidate `5af606d001955a56858c10fb5bb6934dc778a8c9` recorded required CI run `32233348527` / #807 as SUCCESS with 231/231 regressions, typecheck, lint, build and dependency audit. Its exact Preview was `dpl_EVQHb1fM9vREzbTKMDzGH6SeSdTP` READY. The branch recorded merge `6f8686f6506fd6115fd94dd9e5e8fd9a9394c9f2` and production `dpl_BTizBR6fYWG6v9A1RLov95dQnDVc` READY.
- PR #231 moved the then-active operational handoff to `main` at `199398ccc33ddc7c26bd659fb3524ae01338b953`. Docs-only PR #239 then advanced `main` to `037d5f6cebdf1a44cd6b679b8e84c07bb16852d1`, with production `dpl_C6wJRqeHW3M55VEWXrNrEXCDbhmv` READY. That later docs deployment did not by itself change runtime behavior.
- At that cut only, the branch recorded 16 canonical AGIs and 16 agents, all `allow_actions=false`, zero runtime/tool evaluation result rows, and one verified MFA factor. Certification was then incomplete; later 16/16 and 48/48 evidence supersedes this *status*, not the historical observation. Do not repeat enrollment or certification because this old ledger says pending.

## Phase 5 / release-gate cut

Source: `docs/ledger-phase5-reconcile-20260819-2248` at `e308bd033306cbe00929c2515ad095b45c5eb9f6`, especially its ledger, August 19 handoff and recovery snapshot. This is a PUNTO.G historical report, not a fresh provider audit.

- Following PR #254, the source recorded Hocker One `main=434c43524bff7020dba8b42acf18fcdb9516bfc5` and production `dpl_FhWhUWRbQ6brc7ZPB9m13QTYD9Hd` READY, with no errors in its queried six-hour window. That window does not certify later operation.
- PUNTO.G Phase 5 was reported technically closed but activation-gated at `cf09c81cb533d1a3b65db16620fb5124748ba4cd`; seven operational categories had zero active records in that cut. Its `main` was reported unprotected with no required checks. These were then-observed governance and activation limits, not current status.
- The source recorded PUNTO.G PR #14 at `b6296150e2c2b81f13cfc3cdf5d8d544125e0c01` as blocked: CI run `32342459505` / #215 failed `verify`; exact failed-step cause was unknown. No cause should be invented. Phase 6 was release-gated at that cut.
- PR #255 Preview `dpl_xavFfpDksYbxjHuhuGS2JTiQG9UG` READY belonged to prior head `cd64356a0d18bebbab3bedab5f76f0d0194e6c05`, **not** final source tip `e308bd033306cbe00929c2515ad095b45c5eb9f6`.

Neither source branch added runtime code or a migration. No current PUNTO.G branch protection, Neon state, PR #14 disposition, or certification can be inferred from this historical record.
