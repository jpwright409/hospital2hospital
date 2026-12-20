import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import ts from 'typescript';
const key=Symbol.for('h2h.watchlist-catalog'),data=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
const auth=data(`export async function requireUser(){if(globalThis[Symbol.for('h2h.watchlist-catalog')].deny)throw Error('private account detail');}`),catalog=data(`export async function catalogProducts(q,manufacturer,kind,category){const s=globalThis[Symbol.for('h2h.watchlist-catalog')];s.calls.push(q);s.filters=[manufacturer,kind,category];return [{id:'reference',name:'Reference',catalog_number:'SKU-1',manufacturer:'Brand',description:'not in response',facility:'not in response'}];}`);
let source=await readFile(new URL('../src/app/api/watchlist-products/route.ts',import.meta.url),'utf8');for(const[from,to]of[['@/lib/auth/server',auth],['@/lib/inventory/server',catalog],['@/lib/auth/policy',new URL('../src/lib/auth/policy.ts',import.meta.url).href]])source=source.replace(JSON.stringify(from),JSON.stringify(to));const {GET}=await import(data(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText));
test('watchlist catalog endpoint authenticates before reading, bounds search and returns a private reference-only projection',async()=>{
 const s=globalThis[key]={deny:true,calls:[]};let r=await GET(new Request('https://example.test/api/watchlist-products?q=SKU'));assert.equal(r.status,503);assert.equal(s.calls.length,0);assert.ok(!(await r.text()).includes('private account detail'));
 s.deny=false;r=await GET(new Request('https://example.test/api/watchlist-products?q='+ 'x'.repeat(101)));assert.equal(r.status,400);assert.equal(s.calls.length,0);
 r=await GET(new Request('https://example.test/api/watchlist-products?q=SKU&facility=forged&user=forged'));assert.equal(r.status,200);assert.deepEqual(s.calls,['SKU']);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.deepEqual(await r.json(),{products:[{id:'reference',name:'Reference',catalog_number:'SKU-1',manufacturer:'Brand'}]});
});

test('catalog endpoint validates optional filters and forwards only reference-search inputs',async()=>{
 const s=globalThis[key]={deny:false,calls:[]};
 for(const query of['manufacturer=forged','kind=unsafe','category='+ 'x'.repeat(101)])assert.equal((await GET(new Request('https://example.test/api/watchlist-products?'+query))).status,400);
 assert.equal(s.calls.length,0);const maker='11111111-1111-4111-8111-111111111111';const r=await GET(new Request('https://example.test/api/watchlist-products?q=SKU&manufacturer='+maker+'&kind=capital&category=ENT&user=forged'));assert.equal(r.status,200);assert.deepEqual(s.filters,[maker,'capital','ENT']);assert.equal(r.headers.get('vary'),'Cookie');
});
