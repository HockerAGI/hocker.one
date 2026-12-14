# Historical runtime hardening source — June 2026

Source ref: `nova/phase13-2c-k-runtime-hardening-real` at `228d7e75c9810e80e239536aa5038db6cb78659d`. Reconciled against main `0f0af5852c302d1f9d759507ba5d3417559c7800`. Adjacent .txt files preserve all five original changed-file blobs as inert evidence.

- `docs/audits/HOCKER_13_2C_K_RUNTIME_HARDENING_REAL_IMPLEMENTATION_PLAN.md.txt` — `937279193b09f2141201451d33cb858c1b0fa268`
- `src/app/api/agi/runtime/actions/route.ts.txt` — `6186092e2896320003bf65903bdf5bd93ba94db0`
- `src/lib/agi-action-execution.ts.txt` — `60aaca7fc76222f625473439f055278ee66d66af`
- `src/lib/agi-runtime-core.ts.txt` — `ec046420a3d916bebf6f9ce8bee0b48375b1bcca`
- `supabase/migrations/20260605202411_agi_action_queue_hardening.sql.txt` — `b74c0b1981c9441f178cd8048c12c341377463c6`

Current implementation already computes idempotency server-side and conditionally claims approved actions. This candidate addresses a narrower current gap: terminal writes by GitHub, Vercel and MCP workers now bind to project, action, executing state and exact lock owner. A lost claim fails closed and requires reconciliation, not automatic provider replay. Approval/rejection flow and authentication are unchanged. The existing approval gate is not re-certified by this patch.

Historical trace/request/dead-letter and retry metadata, migrations, and competing recovery behavior remain engineering requirements, not implemented by this change. Do not accept client-supplied idempotency, restore old authentication, or insert unverified migrations into the production ledger. Keep the separate recovery branch until its semantics are reconciled. No production DDL or provider action is authorized by this PR. Unit fixtures test compare-and-set semantics; real database concurrency and authenticated acceptance remain required. Original source commit retained as parent; no force push.
