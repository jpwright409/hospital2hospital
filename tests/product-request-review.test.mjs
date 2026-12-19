import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {installStorageContract} from './helpers/storage.mjs';
import {seedApprovedProducts} from './helpers/catalog-fixtures.mjs';
import {emailPayload} from '../scripts/email-delivery.mjs';
import {certificationText,certificationVersion} from '../src/lib/auth/certification.mjs';
const db=new PGlite(),[seller,other,admin,viewer]=Array.from({length:4},randomUUID);
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
const who=id=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[id??'']);
async function as(id,fn,role='authenticated'){await db.exec('begin;set local role '+role);await who(id);try{return await fn();}finally{await db.exec('rollback');}}
const registration={organization_type:'healthcare',street_address:'100 Fictional Road',postal_code:'75001',facility_npi:'1234567893',authorized_facility:true,terms_accepted:true,terms_version:'placeholder-2026-11-04'};
const proposal={manufacturer:'New Request Brand',catalog_number:'NEW-REQUEST',name:'Reference name and description',category:'',product_kind:'disposable'};
const canonical={manufacturer:'Existing Reference',catalog_number:'CATALOG-1',name:'Original shared name',category:'General Surgery',product_kind:'capital'};
let fa,fb,canonicalId;
const submit=(product=proposal,facility=fa,id=randomUUID())=>scalar('select public.submit_product_reference($1,$2,$3)',[id,facility,product]);
const review=(id,revision,decision,note='')=>scalar('select public.review_product_reference($1,$2,$3,$4)',[id,revision,decision,note]);
before(async()=>{
 await db.exec("create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}',banned_until timestamptz,deleted_at timestamptz);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;");await installStorageContract(db);
 for(const f of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'));
 for(const id of[seller,other,admin,viewer])await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,id+'@example.test']);
 await db.query("insert into private.platform_administrators(user_id,bootstrap_reason) values($1,'Fictional request review administrator')",[admin]);
 const ids=[];for(const user of[seller,other]){await who(user);ids.push(await scalar("select public.onboard_organization(gen_random_uuid(),'Fictional Facility','City','TX','hospital','{}',$1)",[registration]));} [fa,fb]=ids;
 await db.query("update public.facilities set status='approved' where id=any($1::uuid[])",[[fa,fb]]);
 await db.query("insert into public.facility_memberships(facility_id,user_id,role,status) values($1,$2,'viewer','active')",[fa,viewer]);
 await seedApprovedProducts(db,[canonical]);canonicalId=await scalar("select id from public.products where catalog_number='CATALOG-1'");
});after(()=>db.close());
test('optional category and omitted description are valid; required identity and live inventory permission remain enforced',async()=>{
 await as(seller,async()=>{const id=await submit();const row=(await db.query('select * from public.product_submissions where id=$1',[id])).rows[0];assert.equal(row.category,'');assert.equal(row.description,'');assert.equal(row.status,'pending');assert.equal(await scalar('select public.submit_product_reference($1,$2,$3)',[id,fa,proposal]),id);});
 for(const user of[other,viewer,admin])await assert.rejects(as(user,()=>submit()),{code:'42501'});
 await assert.rejects(as(null,()=>submit(),'anon'),{code:'42501'});
 await assert.rejects(as(seller,()=>submit({...proposal,name:''})),{code:'22023'});
});
test('exact normalized catalog duplicates require explicit acknowledgement and approval never overwrites shared reference data',async()=>{
 await as(seller,async()=>{
  const product={...canonical,manufacturer:' existing   reference ',name:'Conflicting requested name',category:''};
  const matches=await scalar('select public.product_submission_duplicates($1,$2,$3)',[fa,product.manufacturer,' catalog-1 ']);assert.equal(matches[0].id,canonicalId);
  const id=await submit({...product,duplicate_acknowledged:true});await who(admin);const q=await scalar('select public.product_submission_review_queue()');assert.equal(q.items[0].existing_product_id,canonicalId);assert.equal(q.items[0].facility_name,'Fictional Facility');assert.equal(q.items[0].duplicate_acknowledged,true);
  assert.equal(await review(id,1,'approved'),canonicalId);assert.equal(await scalar('select name from public.products where id=$1',[canonicalId]),canonical.name);
 });
 await assert.rejects(as(seller,()=>submit({...canonical,category:''})),{code:'22023'});
});
test('admins can edit pending requests and approve the saved revision, with a private before/after audit',async()=>{
 await as(seller,async()=>{const id=await submit();await who(admin);await scalar('select public.edit_product_submission($1,1,$2)',[id,{...proposal,name:'Corrected description',catalog_number:'CORRECTED'}]);const pid=await review(id,2,'approved');assert.equal(await scalar('select name from public.products where id=$1',[pid]),'Corrected description');assert.equal(await scalar('select category from public.products where id=$1',[pid]),'Uncategorized');await db.exec('reset role');const audit=(await db.query('select * from private.product_submission_audit where submission_id=$1 order by created_at',[id])).rows;assert.equal(audit.length,2);assert.equal(audit[0].actor_id,admin);assert.equal(audit[0].before_data.name,proposal.name);assert.equal(audit[0].after_data.name,'Corrected description');});
 await assert.rejects(as(seller,()=>scalar("select public.edit_product_submission(gen_random_uuid(),1,'{}')")),{code:'42501'});
});
test('rejection requires notes and queues one plain-text email; old workers skip the new kind',async()=>{
 await as(seller,async()=>{const id=await submit();await who(admin);await review(id,1,'rejected','Please correct the SKU and manufacturer.');await db.exec('set local role service_role');assert.deepEqual(await scalar('select public.claim_email_jobs_v3()'),[]);const jobs=await scalar('select public.claim_email_jobs_v4()');assert.equal(jobs.length,1);assert.equal(jobs[0].kind,'product_rejected');assert.equal(jobs[0].recipient,seller+'@example.test');const payload=emailPayload(jobs[0],{from:'info@example.test',siteUrl:'https://example.test'});assert.match(payload.text,/Please correct the SKU and manufacturer\./);assert.match(payload.text,/https:\/\/example.test\/products\/submit/);assert.equal(payload.html,undefined);});
 await assert.rejects(as(seller,async()=>{const id=await submit();await who(admin);await review(id,1,'rejected','   ');}),{code:'22023'});
 await assert.rejects(as(admin,()=>scalar('select public.claim_email_jobs_v4()')),{code:'42501'});
});
test('rejected requests can be edited and approved; stale email is cancelled and stale revisions cannot change requests',async()=>{
 await as(seller,async()=>{const id=await submit();await who(admin);await review(id,1,'rejected','Correct this product request.');await scalar('select public.edit_product_submission($1,2,$2)',[id,{...proposal,name:'Edited rejected request'}]);const pid=await review(id,3,'approved');assert.ok(pid);assert.equal(await scalar('select name from public.products where id=$1',[pid]),'Edited rejected request');await db.exec('set local role service_role');assert.deepEqual(await scalar('select public.claim_email_jobs_v4()'),[]);});
 await assert.rejects(as(seller,async()=>{const id=await submit();await who(admin);await scalar('select public.edit_product_submission($1,999,$2)',[id,proposal]);}),{code:'22023'});
});
test('deleting rejected requests archives only the request and retains all products and audit evidence',async()=>{
 await as(seller,async()=>{const id=await submit();await who(admin);await review(id,1,'rejected','This request is unnecessary.');await scalar('select public.archive_product_submission($1,2)',[id]);assert.equal((await scalar("select public.product_submission_review_queue('rejected')")).total,0);await db.exec('reset role');assert.equal(await scalar('select count(*)::int from public.product_submissions where id=$1',[id]),1);assert.equal(await scalar('select count(*)::int from private.product_submission_audit where submission_id=$1',[id]),2);assert.equal(await scalar('select count(*)::int from public.products where id=$1',[canonicalId]),1);await db.exec('set local role service_role');assert.deepEqual(await scalar('select public.claim_email_jobs_v4()'),[]);});
 await assert.rejects(as(seller,async()=>{const id=await submit();await who(admin);await scalar('select public.archive_product_submission($1,1)',[id]);}),{code:'22023'});
});
test('review queues are platform-only and disclose potential matching requests without exposing other proposals to sellers',async()=>{
 await as(seller,async()=>{await submit();await who(other);await submit(proposal,fb);await who(admin);const q=await scalar('select public.product_submission_review_queue()');assert.equal(q.total,2);assert.ok(q.items.every(item=>Number(item.matching_requests)===1));await who(seller);assert.equal((await db.query('select id from public.product_submissions')).rows.length,1);});
 await assert.rejects(as(seller,()=>scalar('select public.product_submission_review_queue()')),{code:'42501'});
});
test('approved certification is recorded exactly under a new version while old evidence remains unchanged',async()=>{
 const uid=randomUUID();await db.query('insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,now(),$3)',[uid,'new-certification@example.test',{...registration,display_name:'Approved wording tester',certification_version:certificationVersion}]);
 const snapshot=(await db.query('select * from private.signup_consents where user_id=$1',[uid])).rows[0];assert.equal(snapshot.certification_version,certificationVersion);assert.equal(snapshot.certification,certificationText);
 await as(uid,async()=>{const fid=await scalar("select public.onboard_organization(gen_random_uuid(),'New Certification Facility','City','TX','hospital','{}',$1)",[{...registration,certification_version:certificationVersion}]);const info=await scalar('select public.organization_application($1)',[fid]);assert.equal(info.terms.certification,certificationText);assert.equal(info.terms.certification_version,certificationVersion);});
 const old=(await db.query('select * from private.organization_consents where facility_id=$1',[fa])).rows[0];assert.equal(old.certification_version,'authority-2026-11-04');assert.notEqual(old.certification,certificationText);
});
