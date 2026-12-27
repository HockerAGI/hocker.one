# HOCKER ONE — Operations documentation index

Status: **ACTIVE INDEX**

`docs/operations/` maintains one current source per operational purpose. Dated documents remain historical evidence unless this index marks them current.

## Current operating sources

| Purpose | Current source | Rule |
| --- | --- | --- |
| Current NOVA Developer E2E continuity | [GitHub issue #306](https://github.com/HockerAGI/hocker.one/issues/306) | Active mutable evidence for Hocker One, NOVA and the scoped repos; re-query exact PR HEAD, CI and Production. |
| Current cross-provider reconciliation and branch cleanup | `LAST_KNOWN_STATE.md` + [issue #306](https://github.com/HockerAGI/hocker.one/issues/306) | December 27 UTC verified SYNTIA second-trial success and functional recovery cut; re-query relevant mutable facts. |
| Historical December 1 reconciliation | `LIVE_RECONCILIATION_2026-12-01.md` | Prior audit and branch-cleanup evidence, not current state. |
| Historical September handoff | `HANDOFF_2026-09-05-R2.md` | Archival baseline, **not** present-day production or engineering readiness. |
| Emergency recovery card | `LAST_KNOWN_STATE.md` | Compact pointers only; re-query mutable facts before action. |
| NOVA Developer launch acceptance | [GitHub issue #306](https://github.com/HockerAGI/hocker.one/issues/306) + exact candidate CI/Codex/Preview/Production | Recorded closure is not launch acceptance; require real Owner Gate AGI-origin PR, security gate and recovery evidence. |
| Historical general platform closure | `PLATFORM_CLOSURE_2026-08-30.md` | Prior scope; preserve the August baseline, not current live status. |
| Core AGI certification evidence | GitHub issue `#303` + Supabase durable evidence | Completed scope certificate; do not reopen unless evidence/contracts change materially. |
| Canon/document drift | `DOC_ALIGNMENT_2026-08-19.md` | Historical alignment reference until a newer reconciliation is created. |
| Context Bridge architecture | `CONTEXT_BRIDGE_V1.md` | Shared context architecture/security contract. |
| Context freshness | `CONTEXT_FRESHNESS_POLICY.md` | Checkpoint/manifest freshness semantics. |
| Continuity protocol | `CONTINUITY_PROTOCOL.md` | Durable recovery/checkpoint procedure. |
| Development history | `../00-governance/HOCKER_DEVELOPMENT_LEDGER.md` | Append-only history; mutable pointers are re-queried, not compacted destructively. |
| GitHub Owner Gate | `GITHUB_OWNER_GATE.md` | GitHub action/approval boundary where applicable. |

## Authority rules

1. Production/configuration + DB/logs > `main`/migrations > executable contracts/tests > approved ADR/policies > current canon > historical narrative.
2. A Preview proves only its exact source SHA/tree.
3. Current state belongs to the active handoff/recovery/closure; the Ledger preserves history.
4. Do not create another current Markdown source for the same purpose.
5. Do not use commits as polling/heartbeat.
6. Never delete migration/security/release evidence to simplify the tree.
7. Apply the HOCKER four-filter rescue rule before keeping, adapting, merging or discarding any element.

## New-session startup

`AGENTS.md` → this index → `LAST_KNOWN_STATE.md` → **GitHub issue #306** (latest evidence) → applicable canon/policies → re-query only mutable facts relevant to the next action. Historical December/September/August audits are references, not work to repeat.

## Current milestone

Current recovery source: `LAST_KNOWN_STATE.md` (December 27 UTC). [SYNTIA real second trial completed and independently verified](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8120714556), #535 in production, #533/#534 and automatic dependency proposals consolidated; prior #520–#522 private continuity and #525–#527 bounded HOSTIA acceptances are not to be replayed. First SYNTIA failed trial remains historical evidence; second result is advisory only, no knowledge approval or publication. Next: real source renewal and independently governed review, then explicit Owner decision where applicable. Preserve historical scope certifications without claiming broad autonomy or launch readiness.

Older handoffs and closure snapshots remain historical evidence.
