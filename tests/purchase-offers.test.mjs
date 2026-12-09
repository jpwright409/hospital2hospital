import {test,before,after} from 'node:test';import assert from 'node:assert/strict';import {readFile,readdir} from 'node:fs/promises';import {randomUUID} from 'node:crypto';import {PGlite} from '@electric-sql/pglite';
import {installStorageContract} from './helpers/storage.mjs';import {seedApprovedProducts} from './helpers/catalog-fixtures.mjs';import {offerTotal} from '../src/lib/offers.ts';
const db=new PGlite(),[seller,buyer,buyer2,editor,administrator,viewer,outsider,platform]=Array.from({length:8},randomUUID);let sf,bf,bf2,lid,cid,cid2;
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
async function who(user,facility){await db.exec('reset role');await db.query('update public.profiles set active_facility_id=$1 where id=$2',[facility,user]);await db.query("select set_config('request.jwt.claim.sub',$1,true)",[user??'']);await db.exec('set local role authenticated');}
async function transaction(cb){await db.exec('begin');try{return await cb();}finally{await db.exec('rollback');}}
async function rejected(cb,code){await db.exec('savepoint rejected');try{await assert.rejects(cb,code?{code}:undefined);}finally{await db.exec('rollback to savepoint rejected;release savepoint rejected');}}
const request=(args={})=>scalar('select public.send_purchase_offer($1,$2,$3,$4,$5,$6,$7)',[args.request??randomUUID(),args.conversation??cid,args.facility??bf,args.listingRevision??1,args.quantity??3,args.mode??'list',args.price??null]);
const act=(id,action,revision,facility=sf,extra={})=>scalar('select public.act_purchase_offer($1,$2,$3,$4,$5,$6,$7,$8)',[extra.request??randomUUID(),id,facility,revision,action,extra.price??null,extra.carrier??null,extra.tracking??'']);
const offers=()=>scalar('select public.my_purchase_offers()');const stock=()=>db.query('select quantity,status,revision,price_usd from public.listings where id=$1',[lid]);
const listingRequest=(listing,args={})=>scalar('select public.request_listing_purchase($1,$2,$3,$4,$5,$6,$7)',[args.request??randomUUID(),listing,args.facility??bf,args.revision??1,args.quantity??2,args.mode??'list',args.price??null]);
async function freshListing(){await who(seller,sf);return scalar(`select public.create_inventory_listing($1,jsonb_build_object('id',(select product_id from public.listings where id=$2)),'{"quantity":10,"quantity_unit":"each","units_per_package":1,"price_usd":"100","condition":"New / unopened","sterile":false,"single_use":false}')`,[sf,lid]);}
before(async()=>{
 await db.exec(`create role anon nologin;create role authenticated nologin;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}',banned_until timestamptz,deleted_at timestamptz);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema public,auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;`);await installStorageContract(db);
 for(const file of(await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
 for(const user of[seller,buyer,buyer2,editor,administrator,viewer,outsider,platform])await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[user,user+'@example.test']);
 for(const user of[seller,buyer,buyer2]){await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);const id=await scalar(`select public.onboard_facility_with_registration('Exchange fixture','City','TX','hospital',gen_random_uuid(),'{}','{"organization_type":"healthcare","street_address":"10 Test Street","postal_code":"75001","facility_npi":"1234567893","authorized_facility":true,"terms_accepted":true,"terms_version":"placeholder-2026-11-04"}')`);if(user===seller)sf=id;else if(user===buyer)bf=id;else bf2=id;}
 await db.exec("update public.facilities set status='approved'");await db.query("insert into public.facility_memberships(facility_id,user_id,role) values($1,$2,'inventory_editor'),($1,$3,'administrator'),($4,$5,'viewer')",[sf,editor,administrator,bf,viewer]);await db.query("insert into private.platform_administrators(user_id,bootstrap_reason) values($1,'Test role isolation')",[platform]);
 const product={manufacturer:'Exchange reference',catalog_number:'OFFER-1',name:'Exchange test stock',category:'Equipment',description:'Reference only',product_kind:'capital'};await seedApprovedProducts(db,[product]);await db.query("select set_config('request.jwt.claim.sub',$1,false)",[seller]);
 lid=await scalar('select public.create_inventory_listing($1,$2,$3)',[sf,product,{quantity:10,quantity_unit:'each',units_per_package:1,price_usd:'100',condition:'New / unopened',sterile:false,single_use:false}]);
 for(const user of[buyer,buyer2]){await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);const id=await scalar("select public.contact_listing_seller($1,$2,'Is it available?',gen_random_uuid())",[lid,user===buyer?bf:bf2]);if(user===buyer)cid=id;else cid2=id;}
});after(()=>db.close());

test('Buy This creates one conversation and one structured offer message with the usual seller notification',()=>transaction(async()=>{
 const listing=await freshListing();await who(buyer,bf);const result=await listingRequest(listing);
 assert.ok(result.offer_id&&result.conversation_id);assert.equal((await offers()).items[0].quantity,2);
 const page=await scalar('select public.conversation_page($1)',[result.conversation_id]);assert.equal(page.messages.length,1);assert.match(page.messages[0].body,/Purchase offer sent: 2 each at USD 100.00/);
 assert.equal(await scalar('select count(*)::int from public.purchase_offer_events where offer_id=$1',[result.offer_id]),1);
 await who(seller,sf);const summary=await scalar('select public.my_message_facilities()');assert.equal(Number(summary.find(f=>f.id===sf).unread),3);assert.equal((await offers()).action_count,1);
 assert.equal((await db.query('select quantity,status from public.listings where id=$1',[listing])).rows[0].quantity,10);
}));

test('Buy This reuses the existing facility conversation and shares the messaging offer lifecycle',()=>transaction(async()=>{
 await who(buyer,bf);const result=await listingRequest(lid,{mode:'custom',price:'80.25'});assert.equal(result.conversation_id,cid);
 assert.equal((await scalar('select public.conversation_page($1)',[cid])).messages.length,2);
 await rejected(()=>listingRequest(lid),'22023');assert.equal((await scalar('select public.conversation_page($1)',[cid])).messages.length,2);
 await who(seller,sf);await act(result.offer_id,'counter',1,sf,{price:'90'});await who(buyer,bf);await act(result.offer_id,'accept',2,bf);assert.equal((await offers()).items[0].status,'accepted');
}));

test('listing purchase retries stay exact after stock sells and cannot be replayed for another listing',()=>transaction(async()=>{
 const other=await freshListing();await who(buyer,bf);const submission=randomUUID(),args={request:submission,quantity:10};const result=await listingRequest(lid,args);
 await who(seller,sf);await act(result.offer_id,'accept',1);await who(buyer,bf);assert.deepEqual(await listingRequest(lid,args),result);
 await rejected(()=>listingRequest(lid,{...args,quantity:9}),'22023');await rejected(()=>listingRequest(other,args),'22023');
 assert.equal(await scalar('select count(*)::int from public.conversations where listing_id=$1',[other]),0);
 assert.equal(await scalar('select count(*)::int from public.purchase_offer_events where offer_id=$1',[result.offer_id]),2);
}));

test('listing purchase authorization excludes self-facility, wrong active facility, viewers, outsiders, disabled and anonymous accounts',()=>transaction(async()=>{
 const listing=await freshListing();await rejected(()=>listingRequest(listing,{facility:sf}),'22023');
 for(const user of[viewer,outsider,platform]){await who(user,bf);await rejected(()=>listingRequest(listing),'42501');}
 await who(buyer,bf2);await rejected(()=>listingRequest(listing),'42501');
 await db.exec('reset role');await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[buyer]);await who(buyer,bf);await rejected(()=>listingRequest(listing),'42501');
 await db.exec('reset role;set local role anon');await rejected(()=>listingRequest(listing),'42501');
 await db.exec('reset role');assert.equal(await scalar('select count(*)::int from public.conversations where listing_id=$1',[listing]),0);
}));

test('invalid/stale requests and chat rate failures roll back the newly created conversation too',()=>transaction(async()=>{
 const listing=await freshListing();await who(buyer,bf);
 for(const args of[{revision:99},{quantity:11},{quantity:0},{mode:'custom',price:'1.001'}])await rejected(()=>listingRequest(listing,args),'22023');
 assert.equal(await scalar('select count(*)::int from public.conversations where listing_id=$1',[listing]),0);
 await db.exec('reset role');for(let i=0;i<20;i++)await db.query("insert into public.conversation_messages(conversation_id,sequence,author_user_id,author_facility_id,author_label,body,request_id) values($1,$2,$3,$4,'Test','Rate test',gen_random_uuid())",[cid,300+i,buyer,bf]);await who(buyer,bf);
 await rejected(()=>listingRequest(listing),'22023');assert.equal(await scalar('select count(*)::int from public.conversations where listing_id=$1',[listing]),0);assert.equal((await offers()).total,0);
}));
test('request/counter/accept/shipping are immutable chat events with normal personal message notifications',()=>transaction(async()=>{
 await who(buyer,bf);const id=await request();assert.equal((await offers()).items[0].status,'requested');assert.equal((await offers()).action_count,0);
 await who(seller,sf);assert.equal((await offers()).action_count,1);let summary=await scalar('select public.my_message_facilities()');assert.ok(Number(summary.find(f=>f.id===sf).unread)>=1);await act(id,'counter',1,sf,{price:'75.50'});
 await who(buyer,bf);assert.equal((await offers()).items[0].unit_price,75.5);assert.equal((await offers()).action_count,1);await act(id,'accept',2,bf);const accepted=(await offers()).items[0];assert.equal(accepted.status,'accepted');assert.equal(accepted.quantity,3);
 await who(seller,sf);const row=(await stock()).rows[0];assert.deepEqual(row,{quantity:7,status:'active',revision:2,price_usd:'100.00'});await act(id,'ship',3,sf,{carrier:'UPS',tracking:'TEST-TRACKING'});assert.equal((await offers()).total,0);
 const history=await scalar('select public.my_purchase_offers(1,\'selling\',true)');assert.equal(history.items[0].status,'shipped');assert.equal(history.items[0].tracking_number,'TEST-TRACKING');const events=(await db.query('select action,offer_revision from public.purchase_offer_events where offer_id=$1 order by offer_revision',[id])).rows;assert.deepEqual(events.map(e=>e.action),['request','counter','accept','ship']);assert.deepEqual(events.map(e=>e.offer_revision),[1,2,3,4]);
 await who(buyer,bf);summary=await scalar('select public.my_message_facilities()');assert.equal(Number(summary.find(f=>f.id===bf).unread),1);const messages=await scalar('select public.conversation_page($1)',[cid]);assert.ok(messages.messages.at(-1).body.includes('TEST-TRACKING'));assert.ok(messages.messages.at(-1).body.includes('USD 226.50 total'));assert.equal((await db.query('select count(*)::int n from public.purchase_offer_events')).rows[0].n,4);
}));
test('seller denial and buyer counter rejection close the loop; buyer may withdraw before acceptance',()=>transaction(async()=>{
 await who(buyer,bf);let id=await request();await who(seller,sf);await act(id,'deny',1);await rejected(()=>act(id,'accept',2),'22023');await who(buyer,bf);assert.equal((await offers()).total,0);
 id=await request({mode:'custom',price:'0'});await who(seller,sf);await act(id,'counter',1,sf,{price:'1'});await who(buyer,bf);await act(id,'decline',2,bf);await rejected(()=>act(id,'accept',3,bf),'22023');id=await request();await act(id,'withdraw',1,bf);await rejected(()=>act(id,'counter',2,bf,{price:1}),'22023');await who(seller,sf);assert.equal((await stock()).rows[0].quantity,10);
}));
test('competing buyers cannot overallocate; full allocation marks sold and retries never allocate twice',()=>transaction(async()=>{
 await who(buyer,bf);const req=randomUUID(),a=await request({request:req,quantity:7});assert.equal(await request({request:req,quantity:7}),a);await rejected(()=>request({request:req,quantity:8}),'22023');await rejected(()=>request(),'22023');
 await who(buyer2,bf2);const b=await request({conversation:cid2,facility:bf2,quantity:7});await who(seller,sf);const accept=randomUUID();await act(a,'accept',1,sf,{request:accept});await act(a,'accept',1,sf,{request:accept});assert.equal((await stock()).rows[0].quantity,3);await rejected(()=>act(b,'accept',1),'22023');await act(b,'deny',1);
 await who(buyer2,bf2);const c=await request({conversation:cid2,facility:bf2,quantity:3,listingRevision:2});await who(seller,sf);await act(c,'accept',1);assert.equal((await stock()).rows[0].status,'sold');assert.equal((await stock()).rows[0].revision,3);assert.equal((await scalar('select public.conversation_offer_context($1)',[cid])).listing,null);
}));
test('participant, role, active facility and private-table boundaries hold at every entry point',()=>transaction(async()=>{
 await who(buyer,bf);const id=await request();await rejected(()=>act(id,'deny',1,bf),'22023');
 for(const user of[viewer,outsider,platform]){await who(user,bf);await rejected(()=>request(),'42501');assert.equal(await scalar('select count(*)::int from public.purchase_offers'),0);await rejected(()=>db.query('select * from private.purchase_offer_requests'),'42501');}
 await who(administrator,sf);await rejected(()=>act(id,'accept',1),'42501');assert.equal((await offers()).total,1);assert.equal((await offers()).action_count,0);
 await who(buyer,bf2);await rejected(()=>request(),'42501');await who(buyer,bf);await rejected(()=>db.query('update public.purchase_offers set status=\'accepted\' where id=$1',[id]),'42501');await rejected(()=>db.query('insert into public.purchase_offer_events(offer_id) values($1)',[id]),'42501');
 await db.exec('reset role;set local role anon');await rejected(()=>db.query('select * from public.purchase_offers'),'42501');await rejected(()=>request(),'42501');
}));
test('counter acceptance requires the original buyer and counter author to retain live eligibility',()=>transaction(async()=>{
 await who(buyer,bf);const id=await request();await who(editor,sf);await act(id,'counter',1,sf,{price:'80'});
 await db.exec('reset role');await db.query("update public.facility_memberships set status='revoked' where user_id=$1 and facility_id=$2",[editor,sf]);await who(buyer,bf);await rejected(()=>act(id,'accept',2,bf),'42501');await act(id,'decline',2,bf);
 const next=await request();await db.exec('reset role');await db.query('insert into private.account_controls(user_id,disabled) values($1,true)',[buyer]);await who(seller,sf);await rejected(()=>act(next,'accept',1),'42501');await act(next,'deny',1);await who(buyer,bf);await rejected(()=>request(),'42501');
}));
test('stale revisions, changed prices/packaging, moderation and unavailable inventory fail without allocation',()=>transaction(async()=>{
 await who(buyer,bf);const id=await request();await who(seller,sf);await rejected(()=>act(id,'accept',9),'22023');await db.query('select public.update_inventory_listing($1,1,$2)',[lid,{price_usd:'120'}]);await rejected(()=>act(id,'accept',1),'22023');await act(id,'counter',1,sf,{price:'110'});await who(buyer,bf);await act(id,'accept',2,bf);await who(seller,sf);assert.equal((await stock()).rows[0].quantity,7);
 await who(buyer2,bf2);const other=await request({conversation:cid2,facility:bf2,listingRevision:3});await who(seller,sf);await db.query('select public.update_inventory_listing($1,3,$2)',[lid,{status:'inactive'}]);await rejected(()=>act(other,'accept',1),'22023');await act(other,'deny',1);
}));
test('invalid amounts/quantities, spoofed request reuse and invalid shipping details are rejected',()=>transaction(async()=>{
 await who(buyer,bf);for(const args of[{quantity:0},{quantity:11},{mode:'custom',price:'-1'},{mode:'custom',price:'1.001'},{mode:'list',price:1},{mode:'bogus'}])await rejected(()=>request(args),'22023');
 const id=await request();await who(seller,sf);await rejected(()=>act(id,'counter',1,sf,{price:'NaN'}),'22023');await act(id,'accept',1);await rejected(()=>act(id,'ship',2,sf,{carrier:'USPS'}),'22023');await rejected(()=>act(id,'ship',2,sf,{carrier:'UPS',tracking:'x'.repeat(101)}),'22023');await rejected(()=>act(id,'ship',2,sf,{carrier:'UPS',tracking:'bad\ntracking'}),'22023');await rejected(()=>act(id,'accept',2,sf,{price:'1'}),'22023');await act(id,'ship',2,sf,{carrier:'FedEx'});assert.equal((await offers()).total,0);
}));
test('failed chat rate checks roll back offer creation, event logs and stock updates as one transaction',()=>transaction(async()=>{
 await who(buyer,bf);await db.exec('reset role');for(let i=0;i<20;i++)await db.query("insert into public.conversation_messages(conversation_id,sequence,author_user_id,author_facility_id,author_label,body,request_id) values($1,$2,$3,$4,'Test','Rate test',gen_random_uuid())",[cid,100+i,buyer,bf]);await who(buyer,bf);await rejected(()=>request(),'22023');assert.equal((await offers()).total,0);assert.equal(await scalar('select count(*)::int from public.purchase_offer_events'),0);await who(seller,sf);assert.equal((await stock()).rows[0].quantity,10);
}));
test('acceptance also rolls back stock and offer status if the event message cannot be sent',()=>transaction(async()=>{
 await who(buyer,bf);const id=await request();await db.exec('reset role');for(let i=0;i<20;i++)await db.query("insert into public.conversation_messages(conversation_id,sequence,author_user_id,author_facility_id,author_label,body,request_id) values($1,$2,$3,$4,'Test','Rate test',gen_random_uuid())",[cid,200+i,seller,sf]);await who(seller,sf);await rejected(()=>act(id,'accept',1),'22023');assert.equal((await offers()).items[0].status,'requested');assert.equal((await stock()).rows[0].quantity,10);assert.equal(await scalar('select count(*)::int from public.purchase_offer_events'),1);
}));
test('offer directories are bounded, filtered and private; total formatting keeps large cent totals exact',()=>transaction(async()=>{
 await who(buyer,bf);await request();assert.equal((await scalar("select public.my_purchase_offers(1,'buying')")).total,1);assert.equal((await scalar("select public.my_purchase_offers(1,'selling')")).total,0);await rejected(()=>scalar("select public.my_purchase_offers(0,'all')"),'22023');await who(buyer2,bf2);assert.equal((await offers()).total,0);assert.equal(await scalar('select count(*)::int from public.purchase_offer_events'),0);await db.exec('reset role');await db.query("update public.facilities set status='suspended' where id=$1",[sf]);await who(buyer,bf);assert.equal((await offers()).total,0);await rejected(()=>scalar('select public.conversation_offer_context($1)',[cid]),'42501');assert.equal(offerTotal(3,0.1),'$0.30');assert.equal(offerTotal(1000000000,9999999999.99),'$9,999,999,999,990,000,000.00');
}));
