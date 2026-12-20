import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {installStorageContract} from './helpers/storage.mjs';
import {seedApprovedProducts} from './helpers/catalog-fixtures.mjs';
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
test('additional manufacturers are private suggestions until approval; approved associations retain one canonical product',async()=>{
 await as(seller,async()=>{const id=await submit({...proposal,additional_manufacturer_names:['Parent Company',' parent   company ','Existing Reference']});assert.equal(await scalar("select count(*)::int from public.manufacturers where normalized_name='parent company'"),0);await who(admin);const q=await scalar('select public.product_submission_review_queue()');assert.equal(q.items[0].additional_manufacturer_names.length,2);const pid=await review(id,1,'approved');const names=await scalar('select public.catalog_product_manufacturers($1)',[pid]);assert.equal(names.length,3);assert.equal(names[0].primary,true);assert.equal(names[0].name,proposal.manufacturer);assert.equal(await scalar('select count(*)::int from public.products where id=$1',[pid]),1);assert.equal(await scalar('select count(*)::int from public.listings'),0);});
 await assert.rejects(as(seller,()=>scalar("insert into public.product_manufacturer_links(product_id,manufacturer_id) select id,manufacturer_id from public.products limit 1")),{code:'42501'});
 await assert.rejects(as(seller,()=>scalar("select private.resolve_product_manufacturers(array['Forbidden Brand'])")),{code:'42501'});
});
test('duplicate approval preserves existing product associations and does not create unreviewed extra manufacturer records',async()=>{
 await as(seller,async()=>{const id=await submit({...canonical,duplicate_acknowledged:true,additional_manufacturer_names:['Unapplied Parent']});await who(admin);assert.equal(await review(id,1,'approved'),canonicalId);assert.equal((await scalar('select public.catalog_product_manufacturers($1)',[canonicalId])).length,1);assert.equal(await scalar("select count(*)::int from public.manufacturers where name='Unapplied Parent'"),0);});
});
test('submission manufacturer edits use revisions and exact replay identity, and legacy edits preserve associations',async()=>{
 await as(seller,async()=>{const id=await submit({...proposal,additional_manufacturer_names:['Parent Company']});assert.equal(await submit({...proposal,additional_manufacturer_names:['Parent Company']},fa,id),id);await who(admin);await scalar('select public.edit_product_submission($1,1,$2)',[id,{...proposal,name:'Edited title'}]);assert.deepEqual(await scalar('select additional_manufacturer_names from public.product_submissions where id=$1',[id]),['Parent Company']);await scalar('select public.edit_product_submission($1,2,$2)',[id,{...proposal,additional_manufacturer_names:['Reviewed Parent']}]);const pid=await review(id,3,'approved');assert.ok((await scalar('select public.catalog_product_manufacturers($1)',[pid])).some(m=>m.name==='Reviewed Parent'));});
 await assert.rejects(as(seller,async()=>{const id=await submit({...proposal,additional_manufacturer_names:['Parent Company']});await submit({...proposal,additional_manufacturer_names:[]},fa,id);}),{code:'42501'});
});
test('catalog association edits retain audit/retry guards and support deliberate removal without deleting manufacturers',async()=>{
 await as(admin,async()=>{const mid=await scalar('select manufacturer_id from public.products where id=$1',[canonicalId]),request=randomUUID();const body={...canonical,manufacturer_id:mid,description:'Description',gtin:'',additional_manufacturer_names:['Parent Company']};const args=[request,canonicalId,1,'update',body,'Reviewed manufacturer association',true];const changed=await scalar('select public.admin_manage_catalog_product($1,$2,$3,$4,$5,$6,$7)',args);assert.equal(changed.additional_manufacturer_ids.length,1);assert.deepEqual(await scalar('select public.admin_manage_catalog_product($1,$2,$3,$4,$5,$6,$7)',args),changed);const q=await scalar("select public.admin_catalog_directory('Parent Company')");assert.equal(q.total,1);assert.equal(q.items[0].associated_manufacturers.length,2);await scalar('select public.admin_manage_catalog_product($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),canonicalId,2,'update',{...body,additional_manufacturer_names:[]},'Remove the reviewed association',true]);assert.equal((await scalar('select public.catalog_product_manufacturers($1)',[canonicalId])).length,1);assert.equal(await scalar("select count(*)::int from public.manufacturers where name='Parent Company'"),1);await db.exec('reset role');const audit=(await db.query('select before_data,after_data from private.catalog_admin_audit where id=$1',[request])).rows[0];assert.deepEqual(audit.before_data.additional_manufacturer_ids,[]);assert.equal(audit.after_data.additional_manufacturer_ids.length,1);});
 await assert.rejects(as(seller,()=>scalar("select public.admin_manage_catalog_product(gen_random_uuid(),$1,1,'update','{}','Reviewed manufacturer change',true)",[canonicalId])),{code:'42501'});
});
test('associated manufacturers match catalog and marketplace searches without bypassing expired-stock restrictions',async()=>{
 await as(seller,async()=>{const id=await submit({...proposal,additional_manufacturer_names:['Parent Company']});await who(admin);const pid=await review(id,1,'approved');await who(seller);const lid=await scalar('select public.create_inventory_listing($1,$2,$3)',[fa,{id:pid},{quantity:1,quantity_unit:'each',units_per_package:1,price_usd:10,condition:'New / unopened',inventory_kind:'disposable',sterile:false,single_use:true}]);const mid=await scalar("select id from public.manufacturers where name='Parent Company'");assert.equal((await scalar("select public.catalog_product_options('Parent Company')")).length,1);assert.equal((await scalar("select public.catalog_product_options('', $1)",[mid])).length,1);assert.equal((await scalar('select public.search_inventory_v3(p_manufacturer=>$1)',[mid])).total,1);assert.equal((await scalar("select public.search_inventory_v3(p_query=>'Parent Company')")).total,1);assert.equal((await scalar('select associated_manufacturers from public.marketplace_inventory where id=$1',[lid])).length,2);await db.exec('reset role');await db.query('update public.listings set expiration=current_date-1 where id=$1',[lid]);await db.exec('set local role anon');await who(null);assert.equal((await scalar('select public.search_inventory_v3(p_manufacturer=>$1)',[mid])).total,0);assert.equal(await scalar('select count(*)::int from public.marketplace_inventory where id=$1',[lid]),0);});
});
test('malformed and excessive manufacturer selections are rejected; primary manufacturer cannot be duplicated',async()=>{
 for(const names of[null,{},['X'],['Bad\nName'],Array(21).fill('Brand')])await assert.rejects(as(seller,()=>submit({...proposal,additional_manufacturer_names:names})),{code:'22023'});
 await as(seller,async()=>{const id=await submit({...proposal,additional_manufacturer_names:[proposal.manufacturer,proposal.manufacturer.toUpperCase()]});await who(admin);const pid=await review(id,1,'approved');assert.equal((await scalar('select public.catalog_product_manufacturers($1)',[pid])).length,1);});
 await assert.rejects(as(viewer,()=>submit({...proposal,additional_manufacturer_names:['Parent']})),{code:'42501'});
 await as(other,async()=>assert.ok(await submit({...proposal,additional_manufacturer_names:['Parent']},fb)));
});
test('admin export includes all canonical records and archived products using stable bounded keyset pages',async()=>{
 await as(seller,async()=>{for(let i=0;i<3;i++){await who(seller);const id=await submit({...proposal,catalog_number:'EXPORT-'+i,additional_manufacturer_names:['Parent Company']});await who(admin);await review(id,1,'approved');}await scalar("select public.admin_manage_catalog_product(gen_random_uuid(),$1,1,'archive','{}','Archive product for export test',true)",[canonicalId]);let cursor=null;const rows=[];for(let i=0;i<10;i++){const page=await scalar('select public.admin_catalog_export($1,2)',[cursor]);if(!page.length)break;assert.ok(page.length<=2);rows.push(...page);cursor=page.at(-1).id;}assert.equal(rows.length,4);assert.equal(new Set(rows.map(p=>p.id)).size,4);assert.ok(rows.find(p=>p.id===canonicalId).archived_at);assert.ok(rows.filter(p=>p.id!==canonicalId).every(p=>p.associated_manufacturers.some(m=>m.name==='Parent Company')));assert.ok(rows.every(p=>!('facility_id' in p)&&!('quantity' in p)));});
 for(const user of[seller,viewer])await assert.rejects(as(user,()=>scalar('select public.admin_catalog_export()')),{code:'42501'});
 await assert.rejects(as(null,()=>scalar('select public.admin_catalog_export()'),'anon'),{code:'42501'});
 for(const size of[0,251,null])await assert.rejects(as(admin,()=>scalar('select public.admin_catalog_export(null,$1)',[size])),{code:'22023'});
});
test('parent manufacturer watchlists match new stock and pending emails recheck current associations',async()=>{
 await as(seller,async()=>{await who(other);await db.query("insert into public.watchlists(name,criteria,email_enabled) values('Parent watch','{\"manufacturer\":\"Parent Company\"}',true)");await who(seller);const id=await submit({...proposal,additional_manufacturer_names:['Parent Company']});await who(admin);const pid=await review(id,1,'approved');await who(seller);await scalar('select public.create_inventory_listing($1,$2,$3)',[fa,{id:pid},{quantity:1,quantity_unit:'each',units_per_package:1,price_usd:10,condition:'New / unopened',inventory_kind:'disposable',sterile:false,single_use:true}]);await who(other);assert.equal(await scalar('select count(*)::int from public.watchlist_matches'),1);await db.exec('reset role');await db.query('delete from public.product_manufacturer_links where product_id=$1',[pid]);await db.exec('set local role service_role');assert.deepEqual(await scalar('select public.claim_email_jobs_v4()'),[]);});
});

test('House Account editors can submit the reported Bard products without extra manufacturers, beyond the normal daily cap',async()=>{
 await as(seller,async()=>{
  await db.exec('reset role');
  const houseOwner='bab83af2-1fb8-4117-9572-4ba067ce9000';
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'house-fixture@example.test',now())",[houseOwner]);await who(houseOwner);
  const house=await scalar("select public.onboard_organization(gen_random_uuid(),'House Account','City','TX','hospital','{}',$1)",[registration]);
  await db.query("update public.facilities set status='approved' where id=$1",[house]);
  await db.query("insert into public.facility_memberships(facility_id,user_id,role,status) values($1,$2,'inventory_editor','active')",[house,other]);
  await db.exec('set local role authenticated');await who(other);
  for(let i=0;i<21;i++)await submit({...proposal,catalog_number:'HOUSE-FIXTURE-'+i,additional_manufacturer_names:[],duplicate_acknowledged:false},house);
  for(const [catalog_number,name]of[['5F050603CS','LifeStent Vascular Stent System, 5 dia. x 60 mm Length'],['5992025','Ventralight ST Partially Absorbable Mesh with Echo 2 Positioning System, Ellipse, 8 x 10 in.']]){
   assert.deepEqual(await scalar("select public.product_submission_duplicates($1,'Bard',$2)",[house,catalog_number]),[]);
   const id=await submit({manufacturer:'Bard',catalog_number,name,category:'General Surgery',description:'',product_kind:'capital',additional_manufacturer_names:[],duplicate_acknowledged:false},house);
   assert.equal(await submit({manufacturer:'Bard',catalog_number,name,category:'General Surgery',description:'',product_kind:'capital',additional_manufacturer_names:[],duplicate_acknowledged:false},house,id),id);
  }
  assert.equal(await scalar('select count(*)::int from public.product_submissions where facility_id=$1',[house]),23);
 });
});

test('duplicate preflight works in the transaction mode PostgREST selects for an RPC POST',async()=>{
 // PostgREST executes STABLE/IMMUTABLE RPCs in READ ONLY transactions, even for
 // POST. The permission helper takes FOR SHARE locks and needs READ WRITE.
 const volatility=await scalar("select provolatile from pg_proc where oid='public.product_submission_duplicates(uuid,text,text)'::regprocedure");
 await db.exec(`begin ${volatility==='v'?'read write':'read only'};set local role authenticated`);
 await who(seller);
 try{
  assert.deepEqual(await scalar("select public.product_submission_duplicates($1,'Bard','5992025')",[fa]),[]);
  assert.equal(await scalar("select current_setting('transaction_read_only')"),'off');
 }finally{await db.exec('rollback');}
});

test('duplicate preflight still denies anonymous, unrelated, viewer, administrator-only and disabled callers',async()=>{
 for(const user of[other,viewer,admin])await assert.rejects(as(user,()=>scalar("select public.product_submission_duplicates($1,'Bard','5992025')",[fa])),{code:'42501'});
 await assert.rejects(as(null,()=>scalar("select public.product_submission_duplicates($1,'Bard','5992025')",[fa]),'anon'),{code:'42501'});
 await as(seller,async()=>{await db.exec('reset role');await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[seller]);await db.exec('set local role authenticated');await assert.rejects(scalar("select public.product_submission_duplicates($1,'Bard','5992025')",[fa]),{code:'42501'});});
});
