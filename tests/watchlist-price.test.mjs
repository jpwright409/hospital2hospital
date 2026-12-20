import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {installStorageContract} from './helpers/storage.mjs';
import {seedApprovedProducts} from './helpers/catalog-fixtures.mjs';
const db=new PGlite(),seller=randomUUID(),buyer=randomUUID(),other=randomUUID();let facility;
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
async function as(user,cb,role='authenticated'){await db.exec(`begin;set local role ${role}`);await db.query("select set_config('request.jwt.claim.sub',$1,true)",[user??'']);try{return await cb();}finally{await db.exec('rollback');}}
const product={manufacturer:'Watch Reference',catalog_number:'SHARED-SKU',name:'Watch test equipment',description:'Reference only',category:'Equipment',product_kind:'capital'};
const stock={quantity:2,quantity_unit:'each',units_per_package:1,price_usd:'100.00',condition:'New / unopened',sterile:false,single_use:false,price_negotiable:true,procedure_type:'ENT'};
const create=(price,negotiable=true,p=product)=>scalar('select public.create_inventory_listing($1,$2,$3)',[facility,p,{...stock,price_usd:price,price_negotiable:negotiable}]);
const watch=criteria=>scalar("insert into public.watchlists(name,criteria,email_enabled) values('Price watch',$1,true) returning id",[criteria]);
before(async()=>{
 await db.exec(`create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;`);await installStorageContract(db);
 for(const file of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
 for(const id of[seller,buyer,other])await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,id+'@example.test']);
 await seedApprovedProducts(db,[product,{...product,manufacturer:'Other Reference'}]);await db.query("select set_config('request.jwt.claim.sub',$1,false)",[seller]);
 facility=await scalar(`select public.onboard_facility_with_registration('Test facility','City','TX','hospital',gen_random_uuid(),'{}','{"organization_type":"healthcare","street_address":"10 Test Street","postal_code":"75001","facility_npi":"1234567893","authorized_facility":true,"terms_accepted":true,"terms_version":"placeholder-2026-11-04"}')`);await db.query("update public.facilities set status='approved' where id=$1",[facility]);
});after(()=>db.close());
test('watchlist bounds validate at the database boundary without expanding ownership or private access',async()=>{
 for(const criteria of[{min_price:'-1'},{max_price:'NaN'},{min_price:'1e2'},{min_price:'1.001'},{min_price:'100',max_price:'99'},{max_price:'10000000000'},{negotiable:'false'},{min_price:100},{unexpected:'yes'}])await assert.rejects(as(buyer,()=>watch(criteria)),{code:'22023'});
 await as(buyer,async()=>{for(const criteria of[{min_price:'0'},{max_price:'0'},{min_price:'9999999999.99',max_price:'9999999999.99'},{negotiable:'yes'},{q:'equipment'}])assert.ok(await watch(criteria));const id=await watch({min_price:'1'});await db.query("select set_config('request.jwt.claim.sub',$1,true)",[other]);assert.equal(await scalar('select count(*)::int from public.watchlists where id=$1',[id]),0);assert.equal((await db.query('update public.watchlists set criteria=$1 where id=$2 returning id',[{min_price:'2'},id])).rows.length,0);});
 await assert.rejects(as(null,()=>watch({min_price:'0'}),'anon'),{code:'42501'});await assert.rejects(as(buyer,()=>db.query('select private.watchlist_price_matches($1,1,true)',[{}])),{code:'42501'});
});
test('inclusive range and negotiable AND filters match new stock only, preserve exact manufacturer/SKU identity',async()=>{
 await as(buyer,async()=>{const wid=await watch({catalog_number:'SHARED-SKU',manufacturer:'Watch Reference',min_price:'50.50',max_price:'100',negotiable:'yes'});await db.query("select set_config('request.jwt.claim.sub',$1,true)",[seller]);
  const expected=[await create('50.50'),await create('100')];await create('50.49');await create('100.01');await create('75',false);await create('75',true,{...product,manufacturer:'Other Reference'});
  await db.query("select set_config('request.jwt.claim.sub',$1,true)",[buyer]);assert.deepEqual((await db.query('select listing_id from public.watchlist_matches where watchlist_id=$1 order by listing_id',[wid])).rows.map(r=>r.listing_id).sort(),expected.sort());await db.exec('reset role');assert.equal(await scalar('select count(*)::int from private.email_jobs where watchlist_id=$1',[wid]),2);
 });
});
test('open bounds include zero and unchanged old watchlists still match; no retrospective matches or duplicate emails',async()=>{
 await as(seller,async()=>{const old=await create('20');await db.query("select set_config('request.jwt.claim.sub',$1,true)",[buyer]);const wid=await watch({max_price:'0'}),legacy=await watch({catalog_number:'SHARED-SKU'});assert.equal(await scalar('select count(*)::int from public.watchlist_matches'),0);await db.query("select set_config('request.jwt.claim.sub',$1,true)",[seller]);const id=await create('0');await db.query('select public.update_inventory_listing($1,1,$2)',[id,{price_usd:'0'}]);await db.query("select set_config('request.jwt.claim.sub',$1,true)",[buyer]);assert.equal(await scalar('select count(*)::int from public.watchlist_matches where watchlist_id=$1',[wid]),1);assert.equal(await scalar('select count(*)::int from public.watchlist_matches where watchlist_id=$1',[legacy]),1);assert.equal(await scalar('select count(*)::int from public.watchlist_matches where listing_id=$1',[old]),0);});
});
test('every worker version cancels pending alerts when current price, negotiability or watch criteria no longer match',async()=>{
 for(const rpc of['claim_email_jobs','claim_email_jobs_v2','claim_email_jobs_v3'])for(const change of['price','negotiable','criteria'])await as(buyer,async()=>{const wid=await watch({min_price:'50',max_price:'100',negotiable:'yes'});await db.query("select set_config('request.jwt.claim.sub',$1,true)",[seller]);const id=await create('75');if(change!=='criteria')await db.query('select public.update_inventory_listing($1,1,$2)',[id,change==='price'?{price_usd:'101'}:{price_negotiable:false}]);await db.query("select set_config('request.jwt.claim.sub',$1,true)",[buyer]);if(change==='criteria')await db.query('update public.watchlists set criteria=$1 where id=$2',[{max_price:'50'},wid]);await db.exec('set local role service_role');assert.equal((await scalar('select public.'+rpc+'()')).length,0);await db.exec('reset role');assert.equal(await scalar('select state from private.email_jobs where listing_id=$1',[id]),'cancelled');});
});
test('disabled and unconfirmed accounts cannot save filters; capability is not anonymous',async()=>{
 await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[other]);await assert.rejects(as(other,()=>watch({min_price:'0'})),{code:'42501'});await db.query('delete from private.account_controls where user_id=$1',[other]);await db.query('update auth.users set email_confirmed_at=null where id=$1',[other]);await assert.rejects(as(other,()=>watch({min_price:'0'})),{code:'42501'});await as(buyer,async()=>assert.equal(await scalar('select public.watchlist_price_filters_available()'),true));await assert.rejects(as(null,()=>scalar('select public.watchlist_price_filters_available()'),'anon'),{code:'42501'});
});

const productId=maker=>scalar('select p.id from public.products p join public.manufacturers m on m.id=p.manufacturer_id where m.name=$1 and p.catalog_number=$2',[maker,'SHARED-SKU']);
const saveGroup=(id,revision,items,name='Surgical preference list')=>scalar('select public.save_watchlist_group($1,$2,$3,$4,true,true)',[id,revision,name,items]);
test('grouped watchlists preserve ownership, reject stale changes, retry identically and protect delete revisions',async()=>{
 const p1=await productId('Watch Reference');await db.query('update auth.users set email_confirmed_at=now() where id=$1',[other]);
 await as(buyer,async()=>{
  const id=randomUUID(),items=[{product_id:p1,min_price:'0',max_price:'100',negotiable:'yes'}];
  const first=await saveGroup(id,0,items);assert.equal(first.revision,1);assert.deepEqual(first.criteria,{items});
  assert.equal((await saveGroup(id,0,items)).revision,1);
  const changed=await saveGroup(id,1,items,'Updated name');assert.equal(changed.revision,2);
  await assert.rejects(db.query('select public.save_watchlist_group($1,1,$2,$3,true,true)',[id,'Stale name',items]),{code:'22023'});
 });
 await as(buyer,async()=>{const id=randomUUID(),items=[{product_id:p1}];await saveGroup(id,0,items);await db.query("select set_config('request.jwt.claim.sub',$1,true)",[other]);assert.equal(await scalar('select count(*)::int from public.watchlists where id=$1',[id]),0);await assert.rejects(saveGroup(id,1,items),{code:'42501'});});
 await as(buyer,async()=>{const id=randomUUID();await saveGroup(id,0,[{product_id:p1}]);await assert.rejects(db.query('select public.delete_watchlist_group($1,0)',[id]),{code:'22023'});});
 await as(buyer,async()=>{const id=randomUUID();await saveGroup(id,0,[{product_id:p1}]);await db.query('select public.delete_watchlist_group($1,1)',[id]);assert.equal(await scalar('select count(*)::int from public.watchlists where id=$1',[id]),0);});
 await assert.rejects(as(null,()=>saveGroup(randomUUID(),0,[{product_id:p1}]),'anon'),{code:'42501'});
});
test('group item validation rejects duplicate/unknown products, mixed criteria, malformed prices and quota overflow',async()=>{
 const pid=await productId('Watch Reference');
 for(const criteria of[{items:[]},{items:'bad'},{items:[null]},{items:[{product_id:pid},{product_id:pid}]},{items:[{product_id:randomUUID()}]},{items:[{product_id:pid,max_price:'1e2'}]},{items:[{product_id:pid,recipient:'forged@example.test'}]},{items:[{product_id:pid}],q:'mixed'},{items:Array.from({length:101},()=>({product_id:pid}))}])await assert.rejects(as(buyer,()=>watch(criteria)),{code:'22023'});
 await as(buyer,async()=>{for(let n=0;n<20;n++)await saveGroup(randomUUID(),0,[{product_id:pid}]);await assert.rejects(saveGroup(randomUUID(),0,[{product_id:pid}]),{code:'22023'});});
});
test('multiple exact SKUs match with independent inclusive prices and negotiability, without retrospective fanout',async()=>{
 const p1=await productId('Watch Reference'),p2=await productId('Other Reference');
 await as(buyer,async()=>{const id=randomUUID();await saveGroup(id,0,[{product_id:p1,min_price:'50',max_price:'100',negotiable:'yes'},{product_id:p2,max_price:'25'}]);assert.equal(await scalar('select count(*)::int from public.watchlist_matches where watchlist_id=$1',[id]),0);
  await db.query("select set_config('request.jwt.claim.sub',$1,true)",[seller]);
  const expected=[await create('50'),await create('100'),await create('25',false,{...product,manufacturer:'Other Reference'})];await create('49');await create('75',false);await create('26',true,{...product,manufacturer:'Other Reference'});
  await db.query("select set_config('request.jwt.claim.sub',$1,true)",[buyer]);assert.deepEqual((await db.query('select listing_id from public.watchlist_matches where watchlist_id=$1',[id])).rows.map(r=>r.listing_id).sort(),expected.sort());
 });
});
test('all worker generations recheck removed SKU and changed per-SKU settings before email delivery',async()=>{
 const p1=await productId('Watch Reference'),p2=await productId('Other Reference');
 for(const rpc of['claim_email_jobs','claim_email_jobs_v2','claim_email_jobs_v3','claim_email_jobs_v4'])for(const change of['remove','price'])await as(buyer,async()=>{
  const id=randomUUID();await saveGroup(id,0,[{product_id:p1,max_price:'100'},{product_id:p2}]);await db.query("select set_config('request.jwt.claim.sub',$1,true)",[seller]);const listing=await create('75');await db.query("select set_config('request.jwt.claim.sub',$1,true)",[buyer]);await saveGroup(id,1,change==='remove'?[{product_id:p2}]:[{product_id:p1,max_price:'50'},{product_id:p2}]);await db.exec('set local role service_role');assert.equal((await scalar('select public.'+rpc+'()')).length,0);await db.exec('reset role');assert.equal(await scalar('select state from private.email_jobs where listing_id=$1',[listing]),'cancelled');
 });
});
test('catalog search finds tokenized names and associated manufacturers with bounded reference-only filters',async()=>{
 await db.exec('begin');try{
  const pid=await productId('Watch Reference'),extra=await scalar("insert into public.manufacturers(name) values('Associated Watch Brand') returning id");await db.query('insert into public.product_manufacturer_links(product_id,manufacturer_id) values($1,$2)',[pid,extra]);
  await db.exec('set local role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,true)",[buyer]);
  for(const [query,maker,kind,category,count] of[['Watch equipment',null,'','',2],['Associated Watch',extra,'capital','Equipment',1],['SHARED-SKU',extra,'disposable','',0],['SHARED-SKU',null,'','Other category',0]]){
   const found=await scalar('select public.catalog_product_search($1,$2,$3,$4)',[query,maker,kind,category]);assert.equal(found.length,count);for(const row of found){assert.equal(row.facility_id,undefined);assert.equal(row.quantity,undefined);}
  }
  const makers=await scalar('select public.catalog_product_manufacturers($1)',[pid]);assert.equal(makers.length,2);assert.equal(makers[0].primary,true);
 }finally{await db.exec('rollback');}
});
