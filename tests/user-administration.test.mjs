import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';
import {test,before,after} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {installStorageContract} from './helpers/storage.mjs';import {seedApprovedProducts} from './helpers/catalog-fixtures.mjs';
import {performUserAdminOperation} from '../src/lib/auth/user-admin-operation.mjs';
const db=new PGlite();const [admin,conner,owner,other,unconfirmed]=Array.from({length:5},()=>randomUUID());let facility,listing;
const reason='Owner-authorized account administration test';
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
async function who(user){await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user??'']);}
async function as(user,cb,role='authenticated'){await db.exec(`begin;set local role ${role}`);await who(user);try{return await cb();}finally{await db.exec('rollback');}}
async function service(cb){const previous=await scalar("select current_setting('request.jwt.claim.sub',true)");await db.exec('begin;set local role service_role');await who(null);try{const result=await cb();await db.exec('commit');return result;}catch(e){await db.exec('rollback');throw e;}finally{await db.query("select set_config('request.jwt.claim.sub',$1,false)",[previous??'']);}}
const denied=(user,sql,args=[],role)=>assert.rejects(as(user,()=>db.query(sql,args),role),{code:'42501'});
const begin=(action,target=owner,email='',expected='owner@example.test',id=randomUUID(),name='',note=reason)=>scalar('select public.begin_account_admin_action($1,$2,$3,$4,$5,$6,$7)',[id,action,target,email,name,expected,note]);
const finish=(id,token,success,created=null)=>scalar('select public.finish_account_admin_action($1,$2,$3,$4)',[id,token,success,created]);
before(async()=>{
 await db.exec(`create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb default '{}');create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;`);await db.exec('alter table auth.users add column created_at timestamptz default now(),add column last_sign_in_at timestamptz');await installStorageContract(db);
 for(const f of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'));
 for(const [id,email,confirmed]of[[admin,'admin@example.test',true],[conner,'conner@babursolutions.com',true],[owner,'owner@example.test',true],[other,'other@example.test',true],[unconfirmed,'pending@example.test',false]])await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,case when $3 then now() else null end)",[id,email,confirmed]);
 await db.query("insert into private.platform_administrators(user_id,bootstrap_reason) values($1,'Local admin fixture')",[admin]);
 await db.exec(await readFile(new URL('../supabase/operator/grant-conner-admin.sql',import.meta.url),'utf8'));
 await db.query("insert into private.platform_administrators(user_id,bootstrap_reason) values($1,'Unconfirmed administrator fixture')",[unconfirmed]);
 await who(owner);facility=await scalar("select public.onboard_facility_with_registration('Test facility','Dallas','TX','hospital',gen_random_uuid(),'{}'::jsonb,'{\"organization_type\":\"healthcare\",\"street_address\":\"10 Test Street\",\"postal_code\":\"75001\",\"facility_npi\":\"1234567893\",\"authorized_facility\":true,\"terms_accepted\":true,\"terms_version\":\"placeholder-2026-11-04\"}'::jsonb)");await db.query("update public.facilities set status='approved' where id=$1",[facility]);
 await seedApprovedProducts(db,[{manufacturer:'Trusted test reference',catalog_number:'USERS-1',name:'Test supply',category:'General Surgery'}]);const pid=await scalar("select id from public.products where catalog_number='USERS-1'");
 listing=await scalar('select public.create_inventory_listing($1,$2,$3)',[facility,{id:pid},{quantity:1,quantity_unit:'each',units_per_package:1,price_usd:10,condition:'New / unopened',status:'active',sterile:false,single_use:true,packaging:'',notes:''}]);
 await who(null);
});after(()=>db.close());
test('operator grant targets Conner only and is idempotent without confirming or joining facilities',async()=>{
 await who(null);await db.exec(await readFile(new URL('../supabase/operator/grant-conner-admin.sql',import.meta.url),'utf8'));assert.equal(await scalar('select count(*) from private.platform_administrators where user_id=$1',[conner]),1);assert.equal(await scalar('select count(*) from public.facility_memberships where user_id=$1',[conner]),0);
});
test('directory and audit deny anonymous, facility owners, unrelated and unconfirmed administrators',async()=>{
 for(const user of[owner,other,unconfirmed]){await denied(user,'select public.admin_user_directory()');await denied(user,'select public.admin_account_audit()');await denied(user,'select public.begin_account_admin_action($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),'disable',owner,'','','owner@example.test',reason]);}
 await denied(null,'select public.admin_user_directory()',[],'anon');
 await as(admin,async()=>{const data=await scalar('select public.admin_user_directory($1,1)',['conner@']);assert.equal(data.total,1);assert.equal(data.items[0].platform_administrator,true);assert.deepEqual(Object.keys(data.items[0]).sort(),['disabled','display_name','email','email_confirmed_at','id','platform_administrator']);});
});
test('self and other platform administrators cannot be disabled, enabled or have login emails changed',async()=>{
 for(const target of[admin,conner])for(const action of['disable','enable','email'])await denied(admin,'select public.begin_account_admin_action($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),action,target,'new@example.test','',target===admin?'admin@example.test':'conner@babursolutions.com',reason]);
 await denied(owner,'insert into private.platform_administrators(user_id,bootstrap_reason) values($1,$2)',[owner,reason]);
});
test('disable gates an existing JWT immediately at table, RPC and Storage boundaries',async()=>{
 await who(admin);const photoId=randomUUID(),path=facility+'/'+listing+'/'+photoId+'.webp';
 await db.query("insert into public.listing_photos(id,listing_id,object_path,created_by,state,width,height,size_bytes) values($1,$2,$3,$4,'ready',100,100,100)",[photoId,listing,path,owner]);await db.query("insert into storage.objects(bucket_id,name) values('listing-photos',$1)",[path]);
 await as(owner,async()=>assert.equal((await db.query('select name from storage.objects where name=$1',[path])).rows.length,1));
 const id=randomUUID(),job=await begin('disable',owner,'','owner@example.test',id);assert.equal(job.execute,true);
 await as(owner,async()=>{assert.equal(await scalar('select public.account_access_enabled()'),false);assert.equal((await db.query('select * from public.profiles')).rows.length,0);});
 await as(owner,async()=>{try{const rows=await db.query('select name from storage.objects where name=$1',[path]);assert.equal(rows.rows.length,0);}catch(e){assert.equal(e.code,'42501');}});
 await denied(owner,'select public.set_active_facility($1)',[facility]);await denied(owner,'select public.update_inventory_listing($1,1,$2)',[listing,{status:'sold'}]);await denied(owner,'select public.admin_user_directory()');
 await denied(admin,'select public.finish_account_admin_action($1,$2,true,null)',[id,job.token]);
 await service(()=>finish(id,job.token,false));assert.equal(await scalar('select disabled from private.account_controls where user_id=$1',[owner]),true);
});
test('enable remains blocked until Auth unban succeeds; live Auth bans also block existing JWTs',async()=>{
 await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1",[owner]);await who(admin);const id=randomUUID(),job=await begin('enable',owner,'','owner@example.test',id);
 await assert.rejects(service(()=>finish(id,job.token,true)),{code:'22023'});assert.equal(await scalar('select disabled from private.account_controls where user_id=$1',[owner]),true);
 await db.query('update auth.users set banned_until=null where id=$1',[owner]);await service(()=>finish(id,job.token,true));await as(owner,async()=>assert.equal(await scalar('select public.account_access_enabled()'),true));
 await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1",[other]);await as(other,async()=>assert.equal(await scalar('select public.account_access_enabled()'),false));await db.query('update auth.users set banned_until=null where id=$1',[other]);
});
test('operations reject stale emails, missing confirmation/reasons and duplicates do not execute twice',async()=>{
 await assert.rejects(as(admin,()=>begin('email',owner,'new@example.test','wrong@example.test')),{code:'22023'});await assert.rejects(as(admin,()=>begin('disable',owner,'','owner@example.test',randomUUID(),'','short')),{code:'22023'});
 await who(admin);const id=randomUUID(),a=await begin('email',owner,'new@example.test','owner@example.test',id);assert.equal((await begin('email',owner,'new@example.test','owner@example.test',id)).execute,false);await service(()=>finish(id,a.token,true));assert.equal((await begin('email',owner,'new@example.test','owner@example.test',id)).execute,false);
 await denied(conner,'select public.begin_account_admin_action($1,$2,$3,$4,$5,$6,$7)',[id,'email',owner,'new@example.test','','owner@example.test',reason]);
});
test('uncertain outcomes are journaled, prevent replay and do not expose claim tokens',async()=>{
 await who(admin);const id=randomUUID(),a=await begin('email',other,'changed@example.test','other@example.test',id);await service(()=>finish(id,a.token,null));
 await assert.rejects(as(admin,()=>begin('disable',other,'','other@example.test')),{code:'22023'});await as(admin,async()=>{const logs=await scalar('select public.admin_account_audit()');const row=logs.find(r=>r.id===id);assert.equal(row.state,'uncertain');assert.ok(!Object.keys(row).includes('claim_token'));});
});
test('invitations are pending manual accounts, duplicate emails denied, and account-action limits enforced',async()=>{
 await who(admin);await assert.rejects(as(admin,()=>begin('invite',null,'owner@example.test','',randomUUID(),'New user')),{code:'22023'});
 const id=randomUUID(),a=await begin('invite',null,'invite@example.test','',id,'Invited user');assert.equal(a.execute,true);assert.equal(await scalar("select count(*) from auth.users where email='invite@example.test'"),0);
 const newUser=randomUUID();await db.query('insert into auth.users(id,email) values($1,$2)',[newUser,'invite@example.test']);await service(()=>finish(id,a.token,true,newUser));assert.equal((await begin('invite',null,'invite@example.test','',id,'Invited user')).execute,false);assert.equal(await scalar('select count(*) from public.facility_memberships where user_id=$1',[newUser]),0);
 await who(conner);for(let i=0;i<20;i++)await begin('invite',null,`limit-${i}@example.test`,'',randomUUID(),'Invited user');await assert.rejects(as(conner,()=>begin('invite',null,'limit-21@example.test','',randomUUID(),'Invited user')),{code:'22023'});
});
function mockAdmin(user={id:'target',email:'current@example.test',email_confirmed_at:'2026-10-21'}){const calls=[];return {calls,auth:{admin:{deleteUser:async(id,soft)=>{calls.push(['remove',id,soft]);return {data:{user:{id}}};},getUserById:async id=>{calls.push(['get',id]);return {data:{user}};},updateUserById:async(id,attrs)=>{calls.push(['update',id,attrs]);return {data:{user:{id}}};},inviteUserByEmail:async(email,options)=>{calls.push(['invite',email,options]);return {data:{user:{id:'new',email}}};}},resetPasswordForEmail:async(email,options)=>{calls.push(['reset',email,options]);return {};}}};}
test('Auth operations use immutable target rechecks, narrow attributes and the actual verified reset address',async()=>{
 for(const [action,attrs]of[['disable',{ban_duration:'876000h'}],['enable',{ban_duration:'none'}],['email',{email:'new@example.test'}]]){const mock=mockAdmin();await performUserAdminOperation(mock,{action,targetId:'target',expectedEmail:'current@example.test',email:'new@example.test'},'https://example.test/auth/accept-account');assert.deepEqual(mock.calls,[['get','target'],['update','target',attrs]]);}
 const mock=mockAdmin();await performUserAdminOperation(mock,{action:'reset',targetId:'target',expectedEmail:'current@example.test',email:'forged@example.test'},'https://example.test/auth/accept-account');assert.equal(mock.calls[1][1],'current@example.test');
 const changed=mockAdmin();await assert.rejects(performUserAdminOperation(changed,{action:'email',targetId:'other',expectedEmail:'current@example.test',email:'new@example.test'},''));assert.equal(changed.calls.length,1);
});
test('manual user invitation never sets a password, email confirmation, platform role or facility membership',async()=>{
 const mock=mockAdmin();await performUserAdminOperation(mock,{action:'invite',email:'new@example.test',name:'New user'},'https://example.test/auth/accept-account');assert.deepEqual(mock.calls,[['invite','new@example.test',{data:{display_name:'New user'},redirectTo:'https://example.test/auth/accept-account'}]]);
 await assert.rejects(performUserAdminOperation(mock,{action:'promote'},''));
});

// Exercise the actual Server Action authorization boundary with mock adapters.
const mockKey=Symbol.for('h2h.user-admin-action-test');
const ts=await import('typescript');
const dataModule=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const mockAuth=dataModule(`export async function requirePlatformAdministrator(){const s=globalThis[Symbol.for('h2h.user-admin-action-test')];s.authorizations=(s.authorizations??0)+1;if(s.deny||(s.denyAfter&&s.authorizations>s.denyAfter))throw Error('Administrator required');return {supabase:{rpc:async(name)=>{s.rpcCalls.push(name);return name==='begin_account_admin_action'||name==='begin_account_bulk_item'?s.begin:{data:s.livePermission,error:null};}}};}export function serviceError(){return 'Denied or unavailable';}`);
const mockClient=dataModule(`export function createUserAdmin(){const s=globalThis[Symbol.for('h2h.user-admin-action-test')];s.created++;return s.client;}`);
const mockCache=dataModule('export function revalidatePath(){}');
const mockMode=dataModule('export function getSiteUrl(){return "https://example.test";}');
const mockPolicy=dataModule('export function validUuid(v){return /^[0-9a-f-]{36}$/i.test(v);}');
let actionSource=await readFile(new URL('../src/app/user-admin-actions.ts',import.meta.url),'utf8');
for(const [from,to]of[['next/cache',mockCache],['@/lib/auth/server',mockAuth],['@/lib/supabase/user-admin',mockClient],['@/lib/app-mode',mockMode],['@/lib/auth/policy',mockPolicy],['@/lib/auth/user-admin-operation.mjs',new URL('../src/lib/auth/user-admin-operation.mjs',import.meta.url).href],['@/lib/auth/bulk-users.mjs',new URL('../src/lib/auth/bulk-users.mjs',import.meta.url).href]])actionSource=actionSource.replace(JSON.stringify(from),JSON.stringify(to));
const {manageUser,bulkManageUsers}=await import(dataModule(ts.default.transpileModule(actionSource,{compilerOptions:{module:ts.default.ModuleKind.ESNext,target:ts.default.ScriptTarget.ES2022}}).outputText));
function actionContext(overrides={}){const client=mockAdmin({id:owner,email:'owner@example.test',email_confirmed_at:'2026-10-21'});const finishes=[];client.rpc=async(name,args)=>{finishes.push([name,args]);return {error:null};};const s={deny:false,created:0,client,finishes,rpcCalls:[],livePermission:true,begin:{data:{execute:true,token:randomUUID()},error:null},...overrides};globalThis[mockKey]=s;return s;}
function actionForm(){const f=new FormData();for(const [k,v]of Object.entries({request_id:randomUUID(),operation:'disable',user_id:owner,expected_email:'owner@example.test',reason,confirm:'yes'}))f.set(k,v);return f;}
test('Server Action rejects nonadministrators before creating or using a privileged Auth client',async()=>{
 const s=actionContext({deny:true});await assert.rejects(manageUser({},actionForm()),/Administrator required/);assert.equal(s.created,0);assert.equal(s.client.calls.length,0);assert.equal(s.finishes.length,0);
});
test('Server Action never repeats external work after a duplicate or denied audit reservation',async()=>{
 for(const begin of[{data:{execute:false,state:'succeeded'},error:null},{data:null,error:{code:'42501'}}]){const s=actionContext({begin});await manageUser({},actionForm());assert.equal(s.client.calls.length,0);assert.equal(s.finishes.length,0);}
});
test('Server Action rechecks live administrator permission after reserving an operation',async()=>{
 const s=actionContext({livePermission:false});const result=await manageUser({},actionForm());assert.ok(result.error);assert.equal(s.client.calls.length,0);assert.equal(s.finishes[0][1].p_success,false);
});

test('removal rejects anonymous users, ordinary users, all active administrators and facility owners',async()=>{
 for(const user of[owner,other,unconfirmed,null])await denied(user,'select public.begin_account_admin_action($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),'remove',owner,'','','owner@example.test',reason],user===null?'anon':undefined);
 for(const [target,email,code]of[[admin,'admin@example.test','42501'],[conner,'conner@babursolutions.com','42501'],[owner,'owner@example.test','22023']])await assert.rejects(as(admin,()=>begin('remove',target,'',email)),{code});
 await denied(admin,'select public.authorize_account_removal($1,$2)',[randomUUID(),randomUUID()]);
});

test('removal is fail-closed, irreversible, private, idempotent and preserves shared inventory/history',async()=>{
 const target=randomUUID(),id=randomUUID();await who(null);await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'remove@example.test',now())",[target]);
 await db.query("insert into public.facility_memberships(facility_id,user_id,role) values($1,$2,'inventory_editor')",[facility,target]);
 await db.query('insert into public.saved_listings(user_id,listing_id) values($1,$2)',[target,listing]);
 await who(admin);const buyerFacility=await scalar("select public.onboard_facility_with_registration('Other participant','Austin','TX','hospital',gen_random_uuid(),'{}'::jsonb,'{\"organization_type\":\"healthcare\",\"street_address\":\"10 Test Street\",\"postal_code\":\"75001\",\"facility_npi\":\"1234567893\",\"authorized_facility\":true,\"terms_accepted\":true,\"terms_version\":\"placeholder-2026-11-04\"}'::jsonb)");await db.query("update public.facilities set status='approved' where id=$1",[buyerFacility]);
 const conversation=await scalar('insert into public.conversations(listing_id,buyer_facility_id,seller_facility_id) values($1,$2,$3) returning id',[listing,buyerFacility,facility]);
 const message=await scalar("insert into public.conversation_messages(conversation_id,sequence,author_user_id,author_facility_id,author_label,body,request_id) values($1,1,$2,$3,'Original business author','Retained shared message',gen_random_uuid()) returning id",[conversation,target,facility]);
 await db.query("insert into public.watchlists(user_id,name,criteria) values($1,'Removal watch','{\"q\":\"supply\"}')",[target]);
 await who(admin);const job=await begin('remove',target,'','remove@example.test',id);
 assert.equal((await begin('remove',target,'','remove@example.test',id)).execute,false);
 await as(target,async()=>assert.equal(await scalar('select public.account_access_enabled()'),false));
 await assert.rejects(service(()=>finish(id,job.token,true)),{code:'22023'});
 await assert.rejects(service(()=>scalar('select public.authorize_account_removal($1,$2)',[id,randomUUID()])),{code:'42501'});
 await service(()=>scalar('select public.authorize_account_removal($1,$2)',[id,job.token]));
 await db.query('update auth.users set deleted_at=now(),email=null where id=$1',[target]);
 await service(()=>finish(id,job.token,true));
 assert.equal(await scalar('select count(*) from public.listings where id=$1',[listing]),1);
 await as(owner,async()=>assert.equal(await scalar('select body from public.conversation_messages where id=$1',[message]),'Retained shared message'));
 assert.equal(await scalar('select status from public.facility_memberships where user_id=$1',[target]),'revoked');
 assert.equal(await scalar('select display_name from public.profiles where id=$1',[target]),'Removed user');
 assert.equal(await scalar('select count(*) from public.saved_listings where user_id=$1',[target]),0);
 assert.equal(await scalar('select count(*) from public.watchlists where user_id=$1',[target]),0);
 await as(admin,async()=>{const directory=await scalar('select public.admin_user_directory()');assert.ok(!directory.items.some(u=>u.id===target));});
 await as(target,async()=>assert.equal(await scalar('select public.account_access_enabled()'),false));
 await assert.rejects(as(admin,()=>begin('enable',target,'','remove@example.test')),{code:'22023'});
 assert.equal((await begin('remove',target,'','remove@example.test',id)).execute,false);
});

test('failed or uncertain removals cannot be reenabled or repeated; service rechecks changed target privileges',async()=>{
 const target=randomUUID(),id=randomUUID();await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'failure@example.test',now())",[target]);await who(admin);
 const job=await begin('remove',target,'','failure@example.test',id);
 await db.query("insert into private.platform_administrators(user_id,bootstrap_reason) values($1,'Concurrent fixture')",[target]);
 await assert.rejects(service(()=>scalar('select public.authorize_account_removal($1,$2)',[id,job.token])),{code:'42501'});
 await db.query('delete from private.platform_administrators where user_id=$1',[target]);
 await service(()=>finish(id,job.token,null));
 for(const action of['enable','remove','reset'])await assert.rejects(as(admin,()=>begin(action,target,'','failure@example.test')),{code:'22023'});
 await as(target,async()=>assert.equal(await scalar('select public.account_access_enabled()'),false));
});

test('Auth removal uses only immutable ID and irreversible soft deletion, with no hard-delete fallback',async()=>{
 const mock=mockAdmin();mock.auth.admin.deleteUser=async(id,soft)=>{mock.calls.push(['remove',id,soft]);return {data:{user:null},error:null};};await performUserAdminOperation(mock,{action:'remove',targetId:'target',expectedEmail:'current@example.test'},'');assert.deepEqual(mock.calls,[['get','target'],['remove','target',true]]);
 const failed=mockAdmin();failed.auth.admin.deleteUser=async()=>{throw Error('Storage or network failure');};await assert.rejects(performUserAdminOperation(failed,{action:'remove',targetId:'target',expectedEmail:'current@example.test'},''));assert.equal(failed.calls.length,1);
});

test('Server Action requires typed removal confirmation and a valid service-only live claim before Auth removal',async()=>{
 const form=actionForm();form.set('operation','remove');let s=actionContext();await manageUser({},form);assert.equal(s.created,0);
 form.set('remove_confirmation','owner@example.test');s=actionContext();s.client.rpc=async(name)=>name==='authorize_account_removal'?{error:{code:'42501'}}:{error:null};await manageUser({},form);assert.equal(s.client.calls.length,0);
});

test('email claims reject disabled, banned, removed and unconfirmed recipients/senders without exposing the private queue',async()=>{
 for(const mode of['enabled','disabled','banned','removed','unconfirmed']){
  const user=randomUUID(),email=`${mode}@example.test`;
  await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[user,email]);
  const watch=await scalar("insert into public.watchlists(user_id,name,criteria,email_enabled) values($1,'Test alerts','{\"q\":\"supply\"}',true) returning id",[user]);
  const jobId=await scalar("insert into private.email_jobs(kind,user_id,recipient,watchlist_id,listing_id,payload) values('watchlist',$1,$2,$3,$4,'{}') returning id",[user,email,watch,listing]);
  if(mode==='disabled')await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[user]);
  if(mode==='banned')await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1",[user]);
  if(mode==='removed')await db.query('update auth.users set deleted_at=now() where id=$1',[user]);
  if(mode==='unconfirmed')await db.query('update auth.users set email_confirmed_at=null where id=$1',[user]);
  const claims=await service(()=>scalar('select public.claim_email_jobs(20)'));
  assert.equal(claims.some(j=>j.id===jobId),mode==='enabled');
  assert.equal(await scalar('select state from private.email_jobs where id=$1',[jobId]),mode==='enabled'?'sending':'cancelled');
 }
 await denied(owner,'select public.claim_email_jobs(20)');await denied(admin,'select * from private.email_jobs');
});

test('queued referrals are cancelled when sender access, membership or facility approval changes',async()=>{
 for(const mode of['disabled','revoked','suspended']){
  const sender=randomUUID(),referral=randomUUID();await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",[sender,`${mode}-sender@example.test`]);
  await db.query("insert into public.facility_memberships(facility_id,user_id,role) values($1,$2,'inventory_editor')",[facility,sender]);
  await db.query("insert into public.facility_referrals(id,user_id,facility_id,recipient_email) values($1,$2,$3,'controlled@example.test')",[referral,sender,facility]);
  const job=await scalar("insert into private.email_jobs(kind,user_id,recipient,referral_id,payload) values('referral',$1,'controlled@example.test',$2,'{}') returning id",[sender,referral]);
  if(mode==='disabled')await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[sender]);
  if(mode==='revoked')await db.query("update public.facility_memberships set status='revoked' where user_id=$1",[sender]);
  if(mode==='suspended')await db.query("update public.facilities set status='suspended' where id=$1",[facility]);
  const claims=await service(()=>scalar('select public.claim_email_jobs(20)'));assert.ok(!claims.some(j=>j.id===job));assert.equal(await scalar('select state from private.email_jobs where id=$1',[job]),'cancelled');
  if(mode==='suspended')await db.query("update public.facilities set status='approved' where id=$1",[facility]);
 }
});

test('filtered compact directory is platform-only, paginated and excludes removed accounts while exposing review metadata',async()=>{
 for(const user of[owner,other,unconfirmed])await denied(user,"select public.admin_user_directory_v2('',1,'all')");await denied(null,"select public.admin_user_directory_v2('',1,'all')",[],'anon');
 for(let i=0;i<23;i++)await db.query("insert into auth.users(id,email,email_confirmed_at,created_at) values($1,$2,case when $3 then now() else null end,'2026-10-31'::timestamptz+$4*interval '1 minute')",[randomUUID(),`directory-${i}@example.test`,i%2===0,i]);
 await as(admin,async()=>{
  const page1=await scalar("select public.admin_user_directory_v2('directory-',1,'all')"),page2=await scalar("select public.admin_user_directory_v2('directory-',2,'all')");assert.equal(page1.total,23);assert.equal(page1.items.length,20);assert.equal(page2.items.length,3);assert.equal(page1.items[0].email,'directory-22@example.test');assert.equal(new Set([...page1.items,...page2.items].map(u=>u.id)).size,23);
  const confirmed=await scalar("select public.admin_user_directory_v2('directory-',1,'confirmed')"),unconfirmed=await scalar("select public.admin_user_directory_v2('directory-',1,'unconfirmed')");assert.ok(confirmed.items.every(u=>u.email_confirmed_at));assert.ok(unconfirmed.items.every(u=>!u.email_confirmed_at));assert.equal(confirmed.total+unconfirmed.total,23);
  const owned=await scalar("select public.admin_user_directory_v2('owner@example.test',1,'all')");assert.equal(owned.items[0].facility_owner,true);assert.equal(owned.items[0].facility_count,1);
  const unresolved=await scalar("select public.admin_user_directory_v2('failure@example.test',1,'disabled')");assert.equal(unresolved.items[0].action_pending,true);
  const removed=await scalar("select public.admin_user_directory_v2('remove@example.test',1,'all')");assert.equal(removed.total,0);
 });
 await assert.rejects(as(admin,()=>scalar("select public.admin_user_directory_v2('',1,'forged')")),{code:'22023'});
});

test('bulk item RPC rechecks live administrator/owner/target protections and preserves per-user idempotency',async()=>{
 const args=[randomUUID(),'disable',owner,'owner@example.test',reason],sql='select public.begin_account_bulk_item($1,$2,$3,$4,$5)';
 for(const user of[owner,other,null])await denied(user,sql,args,user===null?'anon':undefined);
 for(const target of[admin,conner])await denied(admin,sql,[randomUUID(),'reset',target,target===admin?'admin@example.test':'conner@babursolutions.com',reason]);
 await assert.rejects(as(admin,()=>scalar(sql,[randomUUID(),'remove',owner,'owner@example.test',reason])),{code:'22023'});
 await assert.rejects(as(admin,()=>scalar(sql,[randomUUID(),'enable',owner,'owner@example.test',reason])),{code:'22023'});
 const target=await scalar("select id from auth.users where email='directory-0@example.test'");
 await assert.rejects(as(admin,()=>scalar(sql,[randomUUID(),'disable',target,'forged@example.test',reason])),{code:'22023'});
 await as(admin,async()=>{const id=randomUUID(),args=[id,'disable',target,'directory-0@example.test',reason];assert.equal((await scalar(sql,args)).execute,true);assert.equal((await scalar(sql,args)).execute,false);await who(target);assert.equal(await scalar('select public.account_access_enabled()'),false);await who(admin);});
 await as(admin,async()=>{const accounts=[...(await scalar("select public.admin_user_directory_v2('directory-',1,'all')")).items,...(await scalar("select public.admin_user_directory_v2('directory-',2,'all')")).items];for(const user of accounts)assert.equal((await scalar(sql,[randomUUID(),'disable',user.id,user.email,reason])).execute,true);});
});

test('non-email cleanup has a bounded 200/hour ceiling while email/identity actions retain their 20/hour limit',async()=>{
 await who(null);await db.query("insert into private.account_admin_audit(id,actor_id,action,email,reason,state) select gen_random_uuid(),$1,'disable','','Bulk limit fixture','failed' from generate_series(1,200)",[admin]);
 const target=await scalar("select id from auth.users where email='directory-0@example.test'");
 await assert.rejects(as(admin,()=>scalar('select public.begin_account_bulk_item($1,$2,$3,$4,$5)',[randomUUID(),'disable',target,'directory-0@example.test',reason])),{code:'22023'});
 await db.exec("delete from private.account_admin_audit where reason='Bulk limit fixture'");
});

function bulkForm(operation='disable',targets=[{id:owner,email:'owner@example.test',requestId:randomUUID()}]){const form=new FormData();for(const[k,v]of Object.entries({operation,targets:JSON.stringify(targets),reason,confirm:'yes',remove_confirmation:'REMOVE'}))form.set(k,v);return form;}
test('bulk Server Action authenticates before selection parsing and rejects oversized/unconfirmed destructive requests',async()=>{
 let s=actionContext({deny:true});await assert.rejects(bulkManageUsers({},bulkForm()),/Administrator required/);assert.equal(s.created,0);
 s=actionContext();const form=bulkForm('remove');form.set('remove_confirmation','');assert.ok((await bulkManageUsers({},form)).error);assert.equal(s.created,0);
 const oversized=Array.from({length:21},()=>({id:randomUUID(),email:'controlled@example.test',requestId:randomUUID()}));assert.ok((await bulkManageUsers({},bulkForm('disable',oversized))).error);assert.equal(s.created,0);
});

test('bulk Server Action uses guarded per-item reservations, never replays duplicates, and reports partial outcomes',async()=>{
 let s=actionContext({begin:{data:{execute:false,state:'succeeded'},error:null}});let result=await bulkManageUsers({},bulkForm());assert.equal(result.results.length,1);assert.equal(s.client.calls.length,0);assert.ok(s.rpcCalls.includes('begin_account_bulk_item'));
 s=actionContext();const targets=[{id:owner,email:'owner@example.test',requestId:randomUUID()},{id:randomUUID(),email:'changed@example.test',requestId:randomUUID()}];result=await bulkManageUsers({},bulkForm('disable',targets));assert.ok(result.results[0].success);assert.ok(result.results[1].error);assert.equal(s.finishes.length,2);assert.equal(s.finishes[1][1].p_success,null);assert.equal(s.client.calls.filter(c=>c[0]==='update').length,1);
});

test('bulk resets reject unconfirmed and Auth-banned targets before any email operation',async()=>{
 const pending=await scalar("select id from auth.users where email='directory-1@example.test'"),confirmed=await scalar("select id from auth.users where email='directory-0@example.test'");
 const sql='select public.begin_account_bulk_item($1,$2,$3,$4,$5)';
 await assert.rejects(as(admin,()=>scalar(sql,[randomUUID(),'reset',pending,'directory-1@example.test',reason])),{code:'22023'});
 await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1",[confirmed]);
 await assert.rejects(as(admin,()=>scalar(sql,[randomUUID(),'reset',confirmed,'directory-0@example.test',reason])),{code:'22023'});await db.query('update auth.users set banned_until=null where id=$1',[confirmed]);
});

test('bulk Server Action stops remaining accounts when live administrator access is revoked',async()=>{
 const s=actionContext({denyAfter:2}),targets=[{id:owner,email:'owner@example.test',requestId:randomUUID()},{id:randomUUID(),email:'not-processed@example.test',requestId:randomUUID()}];const result=await bulkManageUsers({},bulkForm('disable',targets));assert.ok(result.error);assert.equal(result.results.length,1);assert.equal(s.created,1);assert.equal(s.client.calls.filter(c=>c[0]==='update').length,1);
});
