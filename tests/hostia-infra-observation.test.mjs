import test from 'node:test';
import assert from 'node:assert/strict';
import { HOSTIA_INFRA_TOOLS, hostiaInfraGrant, readBoundedInfrastructure } from '../src/lib/hostia-infra-observation.ts';
import { CF_FREE_ACCOUNT, CF_FREE_MODEL } from '../src/lib/cloudflare-zero-credit-policy.ts';
const p='prj_QoUSRUZj4LQmB3qoRF3bnoFOFQPz', id='dpl_4mdxYCtMU5kXaD5hiaoJ34GWCkWH';
const env={VERCEL_ENV:'production',AGI_FREE_NOVA_HOSTIA_CHAT_INFRA_ENABLED:'true',VERCEL_TOKEN:'fixture',CLOUDFLARE_ACCOUNT_ID:CF_FREE_ACCOUNT,CLOUDFLARE_WORKERS_AI_API_TOKEN:'fixture'};
const row=tool=>({project_id:'hocker-one',agi_id:'hostia',tool_key:tool,enabled:false,permission_level:'read_guarded',policy:{execution_enabled:false,owner_gate_required:true,writes_blocked_by_default:true,bounded_observation:hostiaInfraGrant(tool)}});
const alias={alias:'hockerone.vercel.app',projectId:p,deploymentId:id,deployment:{id},redirect:null,deletedAt:null};
const deployment={id,project:{id:p},target:'production',readyState:'READY',meta:{githubCommitRef:'main',githubCommitSha:'bda8b6c1dd8b74a8dad40dec1eabe18354719d84'}};
const fixture=(replies,calls)=>async(url,init)=>{calls.push({url:String(url),method:init.method,redirect:init.redirect});return Response.json(replies.shift());};
test('no call without production toggle or exact scoped assignment',async()=>{
  const calls=[];const fetcher=fixture([],calls);
  for(const tool of HOSTIA_INFRA_TOOLS){
    for(const bad of [{...row(tool),enabled:true},{...row(tool),agi_id:'nova'},{...row(tool),policy:{...row(tool).policy,bounded_observation:undefined}},{...row(tool),permission_level:'admin_guarded'}]){
      await assert.rejects(readBoundedInfrastructure(tool,bad,env,fetcher));
    }
    await assert.rejects(readBoundedInfrastructure(tool,row(tool),{...env,VERCEL_ENV:'preview'},fetcher));
    await assert.rejects(readBoundedInfrastructure(tool,row(tool),{...env,AGI_FREE_NOVA_HOSTIA_CHAT_INFRA_ENABLED:'false'},fetcher));
  }
  assert.deepEqual(calls,[]);
});
test('Vercel: fixed alias, matched production deployment, bounded metadata only',async()=>{
  const calls=[]; const r=await readBoundedInfrastructure('vercel',row('vercel'),env,fixture([alias,deployment],calls));
  assert.equal(r.summary.deployment_state,'READY');assert.equal(r.summary.deployment_id,id);
  assert.equal(r.summary.uptime_verified,false);assert.equal(r.tool_key,'vercel');
  assert.equal(calls.length,2);assert.match(calls[0].url,/^https:\/\/api\.vercel\.com\/v4\/aliases\/hockerone\.vercel\.app\?/);
  assert.match(calls[1].url,/^https:\/\/api\.vercel\.com\/v13\/deployments\/dpl_/);
  assert.ok(calls.every(c=>c.method==='GET'&&c.redirect==='error'));
});
test('Vercel: rejects wrong alias, foreign project, preview, foreign deployment and redirect',async()=>{
  for(const [a,d] of [[{...alias,alias:'wrong.vercel.app'},deployment],[{...alias,projectId:'wrong'},deployment],[{...alias,redirect:'https://evil.invalid'},deployment],[alias,{...deployment,target:'preview'}],[alias,{...deployment,id:'dpl_wrong'}],[alias,{...deployment,project:{id:'wrong'}}]]){
    await assert.rejects(readBoundedInfrastructure('vercel',row('vercel'),env,fixture([a,d],[])));
  }
});
test('Cloudflare: catalog only, exact model, GET and no billing or inference claims',async()=>{
  const calls=[];const r=await readBoundedInfrastructure('cloudflare',row('cloudflare'),env,fixture([{success:true,result:[{name:CF_FREE_MODEL}]}],calls));
  assert.equal(r.summary.model_listed,true);assert.equal(r.summary.inference_verified,false);assert.equal(r.summary.billing_verified,false);assert.equal(r.summary.worker_health_verified,false);
  assert.equal(calls.length,1);assert.match(calls[0].url,/\/ai\/models\/search\?/);assert.equal(calls[0].method,'GET');
  await assert.rejects(readBoundedInfrastructure('cloudflare',row('cloudflare'),env,fixture([{success:true,result:[{name:'wrong'}]}],[])));
});

import { isNovaChatInfrastructureConfirmation, chatDelegationKey, isChatDelegationSource } from '../src/lib/nova-chat-delegation-contract.ts';
test("infrastructure consent is exact and has independent reservation keys",()=>{
 const message='Confirmo que HOSTIA consulte Vercel y Cloudflare en solo lectura.';
 assert.equal(isNovaChatInfrastructureConfirmation(message),true);
 for(const bad of ['No '+message,message+' Cambia permisos.',message.replace('Cloudflare','Supabase')])assert.equal(isNovaChatInfrastructureConfirmation(bad),false);
 const refs=['inspection','inspection_recovery','infrastructure',undefined].flatMap(kind=>['nova','hostia'].map(step=>chatDelegationKey(step,kind)));
 assert.equal(new Set(refs).size,8);
 const ref={session_id:'s',thread_id:'t',message_id:'m',trace_id:'trace',kind:'infrastructure'};
 const row={id:'m',session_id:'s',trace_id:'trace',project_id:'hocker-one',agi_id:'nova',role:'user',content:message,source:{id:'s',thread_id:'t',user_id:'owner',project_id:'hocker-one',agi_id:'nova',channel:'hocker-one',surface:'nova-chat',status:'active',consent_state:'authorized',retention_policy:'durable'}};
 assert.equal(isChatDelegationSource(row,ref,'owner'),true);
 assert.equal(isChatDelegationSource(row,{...ref,kind:'inspection'},'owner'),false);
 assert.equal(isChatDelegationSource({...row,source:{...row.source,consent_state:'revoked'}},ref,'owner'),false);
});
