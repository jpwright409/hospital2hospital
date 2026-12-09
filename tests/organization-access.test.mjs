import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {installStorageContract} from './helpers/storage.mjs';
import {seedApprovedProducts} from './helpers/catalog-fixtures.mjs';
const db=new PGlite(),[seller,health,training,charity,admin,outsider]=Array.from({length:6},randomUUID);
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
const who=id=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[id??'']);
async function as(id,fn,role='authenticated'){await db.exec('begin;set local role '+role);await who(id);try{return await fn();}finally{await db.exec('rollback');}}
let sf,hf,tf,cf,expired,current,undated,pid;
const reg=kind=>({organization_type:kind,street_address:'10 Fictional Street',postal_code:'75001',ein:kind==='healthcare'?null:'123456789',facility_npi:kind==='healthcare'?'1234567893':null,authorized_facility:true,terms_accepted:true,terms_version:'placeholder-2026-11-04'});
const enroll=kind=>scalar("select public.onboard_organization(gen_random_uuid(),'Fictional Organization','City','TX','hospital','{}',$1)",[reg(kind)]);
async function proof(fid){const r=await scalar("select public.reserve_organization_proof($1,'application/pdf',20)",[fid]);await db.query("insert into storage.objects(bucket_id,name,metadata) values('organization-proofs',$1,$2)",[r.object_path,{mimetype:'application/pdf',size:20}]);await scalar('select public.finish_organization_proof($1)',[r.id]);return r;}
before(async()=>{
 await db.exec("create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}',banned_until timestamptz,deleted_at timestamptz);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;");await installStorageContract(db);
 for(const f of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'));
 for(const id of[seller,health,training,charity,admin,outsider])await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,id+'@example.test']);
 await db.query("insert into private.platform_administrators(user_id,bootstrap_reason) values($1,'Fictional test administrator')",[admin]);
 const facilities=[];for(const [user,kind]of[[seller,'healthcare'],[health,'healthcare'],[training,'training'],[charity,'charity']]){await who(user);const f=await enroll(kind);facilities.push(f);if(kind!=='healthcare')await proof(f);await db.query("update public.facilities set status='approved' where id=$1",[f]);}
 [sf,hf,tf,cf]=facilities;
 const product={manufacturer:'Organization test',catalog_number:'ORG-1',name:'Surgical fixture',category:'General Surgery',product_kind:'disposable'};await seedApprovedProducts(db,[product]);pid=await scalar("select id from public.products where catalog_number='ORG-1'");await who(seller);
 const ids=[];for(const date of[await scalar('select (current_date-1)::text'),await scalar('select (current_date+1)::text'),''])ids.push(await scalar('select public.create_inventory_listing($1,$2,$3)',[sf,{id:pid},{quantity:10,quantity_unit:'each',units_per_package:1,price_usd:12,condition:'New / unopened',expiration:date,inventory_kind:'disposable',sterile:false,single_use:true}]));[expired,current,undated]=ids;
});after(()=>db.close());
test('three organization types have private applications and immutable accurate consent records',async()=>{
 await as(training,async()=>{const app=await scalar('select public.organization_application($1)',[tf]);assert.equal(app.organization_type,'training');assert.equal(app.ein,'123456789');assert.equal(app.terms.email,training+'@example.test');assert.equal(app.terms.terms_content,'Terms and Conditions');assert.equal(app.terms.terms_version,'placeholder-2026-11-04');assert.equal(app.terms.ip_address,null);});
 await assert.rejects(as(outsider,()=>scalar('select public.organization_application($1)',[tf])),{code:'42501'});
 await assert.rejects(as(training,()=>scalar('select * from private.organization_consents')),{code:'42501'});
 await as(admin,async()=>assert.equal((await scalar('select public.organization_application($1)',[cf])).organization_type,'charity'));
 await assert.rejects(as(health,()=>scalar("select public.onboard_facility_with_registration('Bypass','City','TX','hospital',gen_random_uuid(),'{}',$1)",[{...reg('healthcare'),street_address:''}])),{code:'22023'});
});
test('document uploads are exact-path, private, bounded and required before approval',async()=>{
 await as(outsider,async()=>{const fid=await enroll('training');const r=await scalar("select public.reserve_organization_proof($1,'application/pdf',20)",[fid]);assert.equal(await scalar("select public.organization_proof_allowed($1,'insert')",[r.object_path]),true);assert.equal(await scalar("select public.organization_proof_allowed($1,'select')",[r.object_path]),false);await db.exec('reset role');await who(admin);await assert.rejects(scalar("select public.review_facility($1,'approved')",[fid]),{code:'22023'});});
 await as(health,async()=>{assert.equal(await scalar("select count(*)::int from storage.objects where bucket_id='organization-proofs'"),0);});
 await as(admin,async()=>assert.equal(await scalar("select count(*)::int from storage.objects where bucket_id='organization-proofs'"),2));
 await assert.rejects(as(health,()=>scalar("select public.reserve_organization_proof($1,'application/pdf',3000001)",[tf])),{code:'42501'});
});
test('only approved training can browse expired inventory; healthcare retains its own private inventory management',async()=>{
 for(const [user,count]of[[health,2],[charity,2],[training,3]])await as(user,async()=>{assert.equal((await scalar('select public.search_inventory_v3()')).total,count);assert.equal(await scalar('select expiration from public.listings where id=$1',[undated]),null);assert.equal((await db.query('select id from public.listings where id=$1',[expired])).rows.length,user===training?1:0);assert.equal(await scalar('select public.photo_can_read($1)',[expired]),user===training);});
 await as(null,async()=>{assert.equal((await scalar('select public.search_inventory_v3()')).total,2);assert.equal(await scalar('select public.photo_can_read($1)',[expired]),false);},'anon');
 await as(seller,async()=>{assert.equal((await db.query('select id from public.listings where id=$1',[expired])).rows.length,1);assert.equal((await scalar('select public.search_inventory_v3(p_facility_id=>$1)',[sf])).total,3);});
 for(const [user,fid]of[[training,tf],[charity,cf]])await assert.rejects(as(user,()=>scalar('select public.create_inventory_listing($1,$2,$3)',[fid,{id:pid},{}])),{code:'42501'});
});
test('expired purchase and contact entry points reject healthcare/charities and allow training with live checks',async()=>{
 for(const [user,fid]of[[health,hf],[charity,cf]])await assert.rejects(as(user,()=>scalar("select public.contact_listing_seller($1,$2,'Interested',gen_random_uuid())",[expired,fid])),{code:'42501'});
 await as(training,async()=>{const cid=await scalar("select public.contact_listing_seller($1,$2,'Training only',gen_random_uuid())",[expired,tf]);assert.equal(await scalar('select public.conversation_access($1)',[cid]),true);const offer=await scalar("select public.send_purchase_offer(gen_random_uuid(),$1,$2,1,1,'list')",[cid,tf]);assert.ok(offer);});
 await as(health,async()=>{const cid=await scalar("select public.contact_listing_seller($1,$2,'Interested',gen_random_uuid())",[current,hf]);await db.exec('reset role');await db.query('update public.listings set expiration=current_date-1 where id=$1',[current]);await db.exec('set local role authenticated');assert.equal(await scalar('select public.conversation_access($1)',[cid]),false);});
});
test('disabled accounts cannot use the House Account exception or application APIs',async()=>{
 await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[seller]);
 await assert.rejects(as(seller,()=>scalar('select public.submit_product_reference(gen_random_uuid(),$1,$2)',[sf,{manufacturer:'New',catalog_number:'2',name:'Fixture',category:'General',product_kind:'capital'}])),{code:'42501'});
 await db.query('delete from private.account_controls where user_id=$1',[seller]);
});

test('expired matches and email claims use the recipient organization and suppress stale queued delivery',async()=>{
 await as(seller,async()=>{
  await db.exec('reset role');
  for(const user of[health,training,charity])await db.query("insert into public.watchlists(user_id,name,criteria,email_enabled) values($1,'Expiry fixture','{\"catalog_number\":\"ORG-1\"}',true)",[user]);
  const lid=await scalar('select public.create_inventory_listing($1,$2,$3)',[sf,{id:pid},{quantity:2,quantity_unit:'each',units_per_package:1,price_usd:10,condition:'New / unopened',expiration:await scalar('select (current_date-1)::text'),inventory_kind:'disposable',sterile:false,single_use:true}]);
  const matches=(await db.query('select w.user_id from public.watchlist_matches m join public.watchlists w on w.id=m.watchlist_id where m.listing_id=$1',[lid])).rows;assert.deepEqual(matches,[{user_id:training}]);
  await db.query('update public.profiles set active_facility_id=$1 where id=$2',[null,training]);
  await db.exec('set local role service_role');assert.deepEqual(await scalar('select public.claim_email_jobs_v3()'),[]);
 });
});
test('training qualification is rechecked after suspension and ownership/membership changes',async()=>{
 await as(training,async()=>{assert.equal(await scalar('select public.listing_date_visible($1)',[expired]),true);await db.exec('reset role');await db.query("update public.facilities set status='suspended' where id=$1",[tf]);await db.exec('set local role authenticated');assert.equal(await scalar('select public.listing_date_visible($1)',[expired]),false);});
 await as(training,async()=>{await db.exec('reset role');await db.query("update public.facility_memberships set status='revoked' where user_id=$1 and facility_id=$2",[training,tf]);await db.exec('set local role authenticated');assert.equal(await scalar('select public.listing_date_visible($1)',[expired]),false);});
});
test('signup consent snapshots do not grant an organization, membership or approval',async()=>{
 const uid=randomUUID();await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',[uid,'signup@example.test',{display_name:'Casey',...reg('training')}]);
 const row=(await db.query('select * from private.signup_consents where user_id=$1',[uid])).rows[0];assert.equal(row.email,'signup@example.test');assert.equal(row.display_name,'Casey');assert.equal(row.organization_type,'training');assert.equal(row.terms_version,'placeholder-2026-11-04');assert.ok(row.accepted_at);
 assert.equal(await scalar('select count(*)::int from public.facility_memberships where user_id=$1',[uid]),0);
 await db.query("update auth.users set raw_user_meta_data='{}' where id=$1",[uid]);assert.equal(await scalar('select display_name from private.signup_consents where user_id=$1',[uid]),'Casey');
});
