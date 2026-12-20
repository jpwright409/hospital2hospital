import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {installStorageContract} from './helpers/storage.mjs';
import {emailPayload} from '../scripts/email-delivery.mjs';
import {runApplicationAlerts} from '../scripts/crm-alert-runner.mjs';
import {spawnSync} from 'node:child_process';
const db=new PGlite(),token='a'.repeat(64),[paul,conner,nick,owner]=Array.from({length:4},randomUUID);
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
const who=id=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[id??'']);
async function as(role,fn){await db.exec('begin;set local role '+role);try{return await fn();}finally{await db.exec('rollback');}}
let fid,training;
before(async()=>{
 await db.exec("create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}',banned_until timestamptz,deleted_at timestamptz);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;");await installStorageContract(db);
 for(const f of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'));
 for(const [id,email] of [[paul,'paul@babursolutions.com'],[conner,'conner@babursolutions.com'],[nick,'nick@babursolutions.com'],[owner,'owner@example.test']])await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,email]);
 for(const id of[paul,conner,nick])await db.query("insert into private.platform_administrators(user_id,bootstrap_reason) values($1,'Fictional CRM administrator')",[id]);
 await db.query("insert into private.crm_credentials(token_hash,enabled,approvals_enabled) values(sha256(convert_to($1,'UTF8')),true,true)",[token]);
 await who(owner);
 const enroll=kind=>scalar("select public.onboard_organization(gen_random_uuid(),'Fictional CRM Facility','City','TX','hospital','{}',$1)",[{organization_type:kind,street_address:'10 Fictional Street',postal_code:'75001',ein:kind==='training'?'123456789':null,facility_npi:kind==='healthcare'?'1234567893':null,authorized_facility:true,terms_accepted:true,terms_version:'placeholder-2026-11-04'}]);
 fid=await enroll('healthcare');training=await enroll('training');await who(null);
});after(()=>db.close());
const page=(key=token,email='paul@babursolutions.com')=>scalar('select public.crm_applications_page($1,$2)',[key,email]);
const review=(id,revision,decision='approved',command=randomUUID(),email='paul@babursolutions.com',reason='')=>scalar('select public.crm_review_application($1,$2,$3,$4,$5,$6,$7)',[token,email,command,id,revision,decision,reason]);
test('bridge requires a valid capability AND a live allowlisted H2H administrator',async()=>{
 await as('anon',async()=>assert.equal((await page()).items.length,2));
 for(const [key,email] of [['b'.repeat(64),'paul@babursolutions.com'],[token,'nick@babursolutions.com'],[null,'paul@babursolutions.com']])await assert.rejects(as('anon',()=>page(key,email)),{code:'42501'});
 await as('postgres',async()=>{await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[paul]);await assert.rejects(page(),{code:'42501'});});
 await assert.rejects(as('anon',()=>scalar('select * from private.crm_credentials')),{code:'42501'});
});
test('snapshots expose no storage paths, keys or invented legacy consent',async()=>{
 const app=(await page()).items.find(x=>x.id===fid);assert.equal(app.legacy,false);assert.equal(app.owner_email,'owner@example.test');assert.ok(app.consent.certification);assert.equal(app.proof_ready,false);assert.equal(JSON.stringify(app).includes('object_path'),false);
 await as('postgres',async()=>{await db.query('delete from private.organization_consents where facility_id=$1',[fid]);await db.query('delete from private.organization_applications where facility_id=$1',[fid]);const old=(await page()).items.find(x=>x.id===fid);assert.equal(old.legacy,true);assert.equal(old.consent,null);});
});
test('approval is guarded, idempotent, audited with actual actor, and retains applicant email behavior',async()=>{
 await as('anon',async()=>{const app=(await page()).items.find(x=>x.id===fid),id=randomUUID();const result=await review(fid,app.revision,'approved',id);assert.equal(result.status,'approved');assert.deepEqual(await review(fid,app.revision,'approved',id),result);await db.exec('reset role');assert.equal(await scalar('select count(*)::int from private.facility_approval_audit where facility_id=$1 and actor_user_id=$2',[fid,paul]),1);assert.equal(await scalar("select count(*)::int from private.email_jobs where kind='facility_approved' and facility_id=$1",[fid]),1);await assert.rejects(review(fid,app.revision,'rejected',id,'paul@babursolutions.com','A changed request'),{code:'42501'});});
});
test('stale review, required proof, rejection reason and rollout switch remain enforced',async()=>{
 const revision=(await page()).items.find(x=>x.id===training).revision;
 await assert.rejects(as('anon',()=>review(training,revision)),{code:'22023'});
 await assert.rejects(as('anon',()=>review(fid,0)),{code:'22023'});
 await assert.rejects(as('anon',()=>review(fid,1,'rejected')),{code:'22023'});
 await as('postgres',async()=>{await db.exec('update private.crm_credentials set approvals_enabled=false');await assert.rejects(review(fid,1),{code:'42501'});});
 await as('anon',async()=>{const app=(await page()).items.find(x=>x.id===fid);const result=await review(fid,app.revision,'rejected',randomUUID(),'conner@babursolutions.com','Insufficient registration information');assert.equal(result.status,'rejected');});
});
test('only two designated recipients are queued and repeated imports do not generate alerts',async()=>{
 assert.deepEqual((await db.query('select distinct recipient from private.crm_application_alerts order by recipient')).rows.map(x=>x.recipient),['conner@babursolutions.com','paul@babursolutions.com']);const count=await scalar('select count(*) from private.crm_application_alerts');await page();await page();assert.equal(await scalar('select count(*) from private.crm_application_alerts'),count);
 await as('service_role',async()=>{const jobs=await scalar('select public.claim_crm_application_alerts()');assert.equal(jobs.length,4);for(const job of jobs)await scalar('select public.finish_crm_application_alert($1,$2,$3)',[job.id,job.claim_token,'fixture-receipt']);assert.deepEqual(await scalar('select public.claim_crm_application_alerts()'),[]);});
 await assert.rejects(as('anon',()=>scalar('select public.claim_crm_application_alerts()')),{code:'42501'});
});
test('alert rendering rejects unapproved recipients; uncertain sends retain stable job identities',async()=>{
 const job={id:'fixture-id',kind:'application_received',recipient:'paul@babursolutions.com',claim_token:'fixture-token',payload:{facility:'Fixture'}};
 const config={from:'H2H <info@example.test>',siteUrl:'https://example.test'};
 assert.match(emailPayload(job,config).text,/crm.babursolutions.com/);assert.throws(()=>emailPayload({...job,recipient:'nick@babursolutions.com'},config));
 const calls=[];const client={rpc:async(name,args)=>{calls.push([name,args]);return {data:name==='claim_crm_application_alerts'?[job]:null};}};
 assert.equal((await runApplicationAlerts(client,config,{send:async()=>{throw Error('uncertain');},pause:async()=>{}})).retry,1);assert.equal(calls[1][1].p_provider_id,null);assert.equal(calls[1][1].p_token,'fixture-token');
 assert.equal((await runApplicationAlerts({rpc:async()=>({error:{code:'PGRST202'}})},config)).awaitingMigration,true);
 await assert.rejects(runApplicationAlerts({rpc:async()=>({error:{code:'42501'}})},config));
});
test('UUID pages cover legacy and current applications once each without sending import alerts',async()=>{
 await as('postgres',async()=>{
  const before=await scalar('select count(*) from private.crm_application_alerts');
  for(let i=0;i<27;i++)await db.query("insert into public.facilities(owner_user_id,name,city,state,facility_type,onboarding_request_id) values($1,$2,'City','TX','hospital',gen_random_uuid())",[owner,'Legacy fixture '+i]);
  const ids=[];let cursor=null;
  do{const result=await scalar('select public.crm_applications_page($1,$2,$3)',[token,'paul@babursolutions.com',cursor]);ids.push(...result.items.map(item=>item.id));cursor=result.next;}while(cursor);
  assert.equal(ids.length,29);assert.equal(new Set(ids).size,29);assert.equal(await scalar('select count(*) from private.crm_application_alerts'),before);
 });
});
test('disabling an alert recipient immediately suppresses queued delivery',async()=>{
 await as('postgres',async()=>{
  await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[conner]);await db.exec('set local role service_role');const jobs=await scalar('select public.claim_crm_application_alerts()');assert.ok(jobs.every(job=>job.recipient==='paul@babursolutions.com'));await db.exec('reset role');assert.equal(await scalar("select count(*)::int from private.crm_application_alerts where recipient='conner@babursolutions.com' and state='cancelled'"),2);
 });
});
test('import operator defaults to no connections and refuses credential pipes or command arguments',()=>{
 const script=new URL('../scripts/crm-import.mjs',import.meta.url);
 const check=spawnSync(process.execPath,[script.pathname.replace(/^\/([A-Za-z]:)/,'$1')],{encoding:'utf8'});assert.equal(check.status,0);assert.match(check.stdout,/no connections or imports/);
 const refused=spawnSync(process.execPath,[script.pathname.replace(/^\/([A-Za-z]:)/,'$1'),'--execute'],{input:'{"token":"do-not-print-this-fixture"}',encoding:'utf8'});assert.equal(refused.status,1);assert.equal((refused.stdout+refused.stderr).includes('do-not-print-this-fixture'),false);
 const args=spawnSync(process.execPath,[script.pathname.replace(/^\/([A-Za-z]:)/,'$1'),'--token','do-not-print-this-fixture'],{encoding:'utf8'});assert.equal(args.status,1);assert.equal((args.stdout+args.stderr).includes('do-not-print-this-fixture'),false);
});
