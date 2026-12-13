# June 2026 runtime audit artifacts

These archives preserve the exact JSON and Markdown blobs from two audit-only branches. They are historical static scans, not current runtime certification or approval to merge the separate hardening/recovery code branches. Use current `main`, issue #306, database state and live logs for present-day claims.

| Archive | Source branch tip | JSON blob | Markdown blob |
| --- | --- | --- | --- |
| `phase-13-2c-j.tar.gz` | `nova/phase13-2c-j-runtime-execution-backbone-audit` at `29c828d9892c63a225e623d72bb6082c6266ccaf` | `28ff06007776610be8cf086a5a425640441985db` | `f06fa540f805a967ab279c904f2e5fceb6481e8a` |
| `phase-13-2c-k.tar.gz` | `nova/phase13-2c-k-runtime-hardening-real-audit` at `0d70d6a27405f9cc9ff721230d6c0076aa83db10` | `fedece232d608d04a7e154c0f0903a0fb5a36240` | `031d9e9b8453e61f3751987419d63e3372bf8161` |

Each file was extracted from its archive and hash-matched against the source Git blob. The archives can be listed with `tar -tzf` and read with `tar -xOzf`; no production migration or runtime change is contained here.
