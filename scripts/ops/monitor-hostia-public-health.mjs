import {appendFile} from "node:fs/promises";
import {probePublicService} from "../../src/lib/hostia-public-health.ts";

const results=await Promise.all(["vercel","cloudflare"].map(tool=>probePublicService(tool)));
const issues=results.filter(r=>r.summary.http_state!=="reachable"||r.summary.dns_state!=="resolved"||r.summary.tls_state!=="valid");
const report={version:"hostia-public-health-v1",checked_at:new Date().toISOString(),observations:results,all_checks_passed:issues.length===0,uptime_verified:false,external_writes_executed:false};
console.log(JSON.stringify(report));
if(process.env.GITHUB_STEP_SUMMARY){
 const content=["## HOSTIA: public health observations","", "| Service | HTTP contract | DNS resolution | TLS | Certificate expiry |","|---|---|---|---|---|",...results.map(r=>`| ${r.tool_key} | ${r.summary.http_state} (${r.summary.http_status??"—"}) | ${r.summary.dns_state} | ${r.summary.tls_state} | ${r.summary.certificate_expires_at??"Unknown"} |`),"","These are point-in-time public observations, not a guarantee of uptime, authenticated routes, correct authoritative DNS, or scheduled execution. Unknown is not confirmed downtime."].join("\n");
 await appendFile(process.env.GITHUB_STEP_SUMMARY,content+"\n");
}
process.exitCode=issues.length===0?0:1;
