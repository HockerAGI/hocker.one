# Historical NOVA Workspace AGIs panel — September 2026

Original branch: `feat/nova-workspace-agis-2026-09-05`.
Original head: `0c60119d0cac6f40e3cf1b0180f7fd19920e3f67`.
Original path: `src/components/NovaWorkspaceAgis.tsx`.
Original Git blob: `7d9c3b2a9597de58545c30f481e69c690f4f33e6`.
The adjacent .txt file preserves the exact original blob and is not active code.

## Reconciliation

The current protected `/agis` page already uses the canonical operational snapshot and certification evidence, including per-agent last activity and last run. Its private-session layout remains authoritative. The old `/owner/agis` page is a placeholder; this candidate turns that entry into a private-session-checked redirect to the existing page, without introducing an additional registry, database query, new role, API, or catalog synchronization.

The historical overlay calls an absent endpoint (`/api/agi/agents`), hardcodes action count, and does not establish per-agent freshness from actual run evidence. It must not be reactivated unchanged.

The protected NOVA Workspace AGI shortcut remains a separate functional requirement under issue #306 and #474, after exact-head authenticated acceptance. A future shortcut should reuse the canonical view, not create another registry. No current certification, live runtime availability, or protected mobile acceptance is asserted by this change.

This branch was reconciled onto the exact current main tree while retaining the original source commit as a parent, without a force push. The archive provides recoverable source evidence. Do not merge until candidate checks and applicable authenticated route acceptance are complete.
