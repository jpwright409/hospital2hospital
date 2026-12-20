import {deliverEmail} from './email-delivery.mjs';

export async function runApplicationAlerts(client,config,{send=deliverEmail,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
 const claim=await client.rpc('claim_crm_application_alerts',{p_limit:20});
 // Staggered rollout: an older database has no alert trigger or queued jobs yet.
 if(claim.error?.code==='PGRST202')return {claimed:0,accepted:0,retry:0,awaitingMigration:true};
 if(claim.error||!Array.isArray(claim.data))throw new Error('Application alert queue is unavailable.');
 const result={claimed:claim.data.length,accepted:0,retry:0};
 for(const job of claim.data){
  let receipt=null;
  try{receipt=await send(job,config);}catch{ /* Preserve the stable job identity on uncertain delivery. */ }
  const done=await client.rpc('finish_crm_application_alert',{p_id:job.id,p_token:job.claim_token,p_provider_id:receipt});
  if(done.error)throw new Error('Application alert receipt could not be recorded.');
  if(receipt)result.accepted++;else result.retry++;
  await pause(650);
 }
 return result;
}
