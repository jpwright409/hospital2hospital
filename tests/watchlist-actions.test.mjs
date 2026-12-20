import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import ts from 'typescript';
const key=Symbol.for('h2h.watchlist-actions'),data=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
const auth=data(`export async function requireUser(){const s=globalThis[Symbol.for('h2h.watchlist-actions')];s.auth++;if(s.deny)throw Error('Denied');const query={insert:v=>{s.values=v;return query;},update:v=>{s.values=v;return query;},eq:(...a)=>{s.where.push(a);return query;},select:async()=>({data:[{id:'saved'}]})};return {user:{id:'caller'},supabase:{rpc:async(name,args)=>{s.rpc.push(name);s.args=args;return {data:s.ready,error:s.ready?null:{code:'PGRST202'}};},from:()=>query}};}export function loadAccount(){}export function serviceError(){return 'Unavailable';}`);
const cache=data(`export function revalidatePath(path){globalThis[Symbol.for('h2h.watchlist-actions')].paths.push(path);}`),email=data(`export function emailDeliveryConfigured(){return true;}`);
let source=await readFile(new URL('../src/app/community-actions.ts',import.meta.url),'utf8');for(const [from,to]of[['@/lib/auth/server',auth],['next/cache',cache],['@/lib/email-config',email],['@/lib/auth/policy',new URL('../src/lib/auth/policy.ts',import.meta.url).href]])source=source.replace(JSON.stringify(from),JSON.stringify(to));const {saveWatchlist,saveWatchlistGroup,deleteWatchlistGroup}=await import(data(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText));
const context=changes=>globalThis[key]={auth:0,ready:true,rpc:[],where:[],paths:[],...changes};function form(extra={}){const f=new FormData();for(const[k,v]of Object.entries({id:'11111111-1111-4111-8111-111111111111',name:'Watch',enabled:'yes',...extra}))f.set(k,v);return f;}
test('watchlist action requires live caller and refuses invalid price bounds before mutation',async()=>{
 context({deny:true});await assert.rejects(saveWatchlist({},form({min_price:'0'})),/Denied/);
 for(const fields of[{min_price:'-1'},{min_price:'1e2'},{max_price:'1.001'},{min_price:'2',max_price:'1'},{max_price:'10000000000'}]){const s=context();assert.ok((await saveWatchlist({},form(fields))).error);assert.equal(s.values,undefined);}
});
test('watchlist action preserves zero/decimal/open bounds and only selected criteria, scoped to caller',async()=>{
 const s=context();assert.ok((await saveWatchlist({},form({existing:'yes',manufacturer:'Reference',catalog_number:'SKU-1',min_price:'0',max_price:'10.50',negotiable:'yes',email_enabled:'yes',user_id:'forged',facility_id:'forged'}))).success);assert.deepEqual(s.values.criteria,{catalog_number:'SKU-1',manufacturer:'Reference',min_price:'0',max_price:'10.50',negotiable:'yes'});assert.deepEqual(s.where,[['id','11111111-1111-4111-8111-111111111111'],['user_id','caller']]);assert.deepEqual(s.rpc,['watchlist_price_filters_available']);assert.deepEqual(s.paths,['/watchlist']);
 const legacy=context({ready:false});assert.ok((await saveWatchlist({},form({catalog_number:'SKU-1'}))).success);assert.equal(legacy.rpc.length,0);
 const absent=context({ready:false});assert.ok((await saveWatchlist({},form({min_price:'0'}))).error);assert.equal(absent.values,undefined);
});

test('group actions validate exact product items, preserve revisions and ignore forged account identity',async()=>{
 const pid='22222222-2222-4222-8222-222222222222',items=[{product_id:pid,min_price:'0',max_price:'10.50',negotiable:'yes'}];
 const s=context();assert.ok((await saveWatchlistGroup({},form({revision:'3',items:JSON.stringify(items),user_id:'forged',facility_id:'forged',email_enabled:'yes'}))).success);
 assert.deepEqual(s.rpc,['save_watchlist_group']);assert.deepEqual(s.args,{p_id:'11111111-1111-4111-8111-111111111111',p_revision:3,p_name:'Watch',p_items:items,p_enabled:true,p_email_enabled:true});
 for(const values of[{revision:'x',items:JSON.stringify(items)},{revision:'0',items:'invalid'},{revision:'0',items:JSON.stringify([])},{revision:'0',items:JSON.stringify([items[0],items[0]])},{revision:'0',items:JSON.stringify([{product_id:pid,recipient:'forged'}])},{revision:'0',items:JSON.stringify([{product_id:pid,min_price:'1e2'}])}]){const invalid=context();assert.ok((await saveWatchlistGroup({},form(values))).error);assert.equal(invalid.rpc.length,0);}
 context({deny:true});await assert.rejects(saveWatchlistGroup({},form({revision:'0',items:JSON.stringify(items)})),/Denied/);
});
test('group deletion requires explicit confirmation and forwards a checked revision through the owner-guarded RPC',async()=>{
 const s=context();assert.ok((await deleteWatchlistGroup({},form({revision:'2'}))).error);assert.equal(s.rpc.length,0);assert.ok((await deleteWatchlistGroup({},form({revision:'2',confirm:'yes',user_id:'forged'}))).success);assert.deepEqual(s.rpc,['delete_watchlist_group']);assert.deepEqual(s.args,{p_id:'11111111-1111-4111-8111-111111111111',p_revision:2});
});
