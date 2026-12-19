import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import ts from 'typescript';
import {csvCell,catalogCsvHeader,catalogCsvRows} from '../src/lib/admin/catalog-csv.mjs';
const key=Symbol.for('h2h.catalog-export'),data=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
const auth=data(`export async function authenticatedClient(){const s=globalThis[Symbol.for('h2h.catalog-export')];return {user:s.signedOut?null:{email_confirmed_at:s.unconfirmed?null:'yes'},supabase:{rpc:async(name,args)=>{s.calls.push([name,args]);return s.pages.shift()??{data:[]};}}};}`);
let source=await readFile(new URL('../src/app/admin/catalog/export/route.ts',import.meta.url),'utf8');for(const[from,to]of[['@/lib/auth/server',auth],['@/lib/admin/catalog-csv.mjs',new URL('../src/lib/admin/catalog-csv.mjs',import.meta.url).href]])source=source.replace(JSON.stringify(from),JSON.stringify(to));const {GET}=await import(data(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText));
const context=changes=>globalThis[key]={calls:[],pages:[],...changes};
const product=(id,changes={})=>({id,catalog_number:'000123',name:'Product, "one"',description:'Line one\nLine two',category:'Surgical',manufacturer:'Primary Brand',associated_manufacturers:[{name:'Primary Brand',primary:true},{name:'Parent Company',primary:false}],product_kind:'capital',revision:1,...changes});
test('CSV preserves Unicode, quotes, line breaks and SKU text while protecting spreadsheet formula cells',()=>{
 assert.equal(catalogCsvHeader.charCodeAt(0),0xFEFF);assert.equal(csvCell('000123'),'"000123"');assert.equal(csvCell('Mölnlycke, "Health"'),'"Mölnlycke, ""Health"""');
 for(const value of['=SUM(1,2)','+cmd','-1+2','@SUM(A1)',' \t=HYPERLINK("x")','\uFEFF=1'])assert.ok(csvCell(value).startsWith('"\''));
 const text=catalogCsvRows([product('one')]);assert.ok(text.includes('"Product, ""one"""'));assert.ok(text.includes('"Line one\nLine two"'));assert.ok(text.includes('"Parent Company"'));assert.ok(text.includes('"Reusable/Capital Equipment"'));assert.ok(!text.includes('"Primary Brand / Parent Company"'));
});
test('export authenticates before data retrieval and rejects non-admin or failed initial batches without a download',async()=>{
 for(const changes of[{signedOut:true},{unconfirmed:true}]){const s=context(changes);const response=await GET();assert.equal(response.status,401);assert.equal(s.calls.length,0);}
 const s=context({pages:[{error:{code:'42501',message:'private database detail'}}]});const denied=await GET();assert.equal(denied.status,403);assert.equal(s.calls.length,1);assert.ok(!(await denied.text()).includes('private database detail'));
});
test('export streams every bounded page, includes archived products and uses only whitelisted reference columns',async()=>{
 const s=context({pages:[{data:[product('first')]},{data:[product('second',{archived_at:'2026-12-19',private_email:'should-not-appear'})]},{data:[]}]});const response=await GET();assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');assert.match(response.headers.get('content-disposition'),/attachment; filename="h2h-products-.*\.csv"/);assert.equal(response.headers.get('content-type'),'text/csv; charset=utf-8');const body=await response.text();assert.ok(body.includes('"first"'));assert.ok(body.includes('"second"'));assert.ok(body.includes('"Archived"'));assert.ok(!body.includes('should-not-appear'));assert.deepEqual(s.calls,[['admin_catalog_export',{p_after:null,p_limit:250}],['admin_catalog_export',{p_after:'first',p_limit:250}],['admin_catalog_export',{p_after:'second',p_limit:250}]]);
});
test('a failed later page or revoked administrator aborts the download instead of silently completing a partial export',async()=>{
 context({pages:[{data:[product('first')]},{error:{code:'42501'}}]});const response=await GET();assert.equal(response.status,200);await assert.rejects(response.text(),/interrupted/);
});
