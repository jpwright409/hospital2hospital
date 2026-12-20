import {emailConfiguration} from './email-runner.mjs';
import {runApplicationAlerts} from './crm-alert-runner.mjs';
let config;
try{config=emailConfiguration(process.env);}catch{}
if(!process.argv.includes('--execute'))console.log(JSON.stringify({configured:!!config,mode:'configuration only; no connections or sends'}));
else try{
 if(!config)throw new Error('Incomplete configuration.');
 const {createClient}=await import('@supabase/supabase-js');
 const client=createClient(config.url,config.key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(30000)})}});
 const result=await runApplicationAlerts(client,config.delivery);console.log(JSON.stringify(result));if(result.retry)process.exitCode=1;
}catch{console.error('Application alert delivery did not complete. Check the queue and provider receipts.');process.exitCode=1;}
