# Historical execution recovery source — June 2026

Original source branch: `nova/phase13-2n-execution-recovery-autonomous-closure` at `fae6c933cb7353557abe39a03e85925360f5d3c8`; five original commits. The eight adjacent .txt files preserve exact original Git blobs, not active code.

- `src/app/api/_lib.ts.txt` — `6a9ede97cd42fd478b255ecc3984d1fbe6c4f6b1`
- `src/app/api/agi/runtime/actions/decision/route.ts.txt` — `febc845b774766138b05c6d1ac83bc4502651e2e`
- `src/app/api/agi/runtime/actions/execute/route.ts.txt` — `3e5b0632e02addbf38152148daf37f6feba9b52c`
- `src/app/api/agi/runtime/actions/route.ts.txt` — `13558dffd349c7575101870b19e59a7b4c324b23`
- `src/app/api/agi/runtime/github/route.ts.txt` — `e22d1b904fb8451e0b7e54de8820e9e149537984`
- `src/app/api/nova/chat/route.ts.txt` — `9ec0ecd09cca91fe607564f85e0ead04c05bb0e4`
- `src/lib/agi-action-execution.ts.txt` — `3cc7d5d4396ce4932bdecfa756d181c2f1645e25`
- `supabase/migrations/20260608_012755_agi_action_queue_execution_recovery.sql.txt` — `870f975c7f0540ac762daac2564285ef14b8b4e9`

## Current reconciliation

The legacy candidate included replacement authentication, retry scheduling, failure classification and extra SQL columns. These were not promoted: the current Owner/AAL2 and Preview guards remain authoritative, and ambiguous provider results must never trigger automatic replay.

The integrated NOVA candidate uses its existing claim-bound finalizer. For a failed terminal result, it records conservative outcome uncertainty, required reconciliation and automatic_retry=false in existing execution_result JSON. A failed or thrown persistence response returns an explicit 503 uncertainty code; a lost claim returns 409. MCP no longer suppresses persistence/claim uncertainty. The existing executing and execution_failed blocking statuses remain unchanged. No new table, column, migration, provider operation, retry scheduler, grants, or auth changes. These flags are evidence for reconciliation, not proof of a provider-side effect or automatic recovery. Successful writes retain the original result.

Remaining work: validate the combined candidate's actual isolated DB concurrency and authenticated routes; design provider-specific read-only outcome verification and explicit Owner-reviewed recovery based on evidence. Never retry ambiguous external writes or claim dead-letter/automatic closure is implemented. Historical source remains referenced until this candidate is accepted and archived in main.
