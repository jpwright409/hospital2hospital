"use client";
import Link from "next/link";
import {useActionState,useRef,useState} from "react";
import {saveWatchlistGroup,deleteWatchlistGroup} from "@/app/community-actions";
import {ActionForm} from "./account-forms";
import {WatchlistPrice} from "./watchlist-filters";
export type WatchItem={product_id:string;min_price?:string;max_price?:string;negotiable?:string};
export type CatalogOption={id:string;name:string;manufacturer:string;catalog_number:string};
export type WatchGroup={id:string;name:string;revision:number;enabled:boolean;email_enabled:boolean;criteria:{items:WatchItem[]}};
type Filters={manufacturers:{id:string;name:string}[];categories:string[]};
const describe=(p:CatalogOption)=>`${p.manufacturer} — ${p.catalog_number} — ${p.name}`;
export function WatchGroupEditor({watch,products,filters,emailReady,existing=false}:{watch:WatchGroup;products:CatalogOption[];filters:Filters;emailReady:boolean;existing?:boolean}){
 const [items,setItems]=useState<WatchItem[]>(watch.criteria.items),[catalog,setCatalog]=useState(products),[name,setName]=useState(watch.name),[id,setId]=useState(watch.id);
 const [editing,setEditing]=useState<WatchItem|null>(null),[pickerKey,setPickerKey]=useState(0);
 const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLButtonElement|null>(null);
 const [state,action,pending]=useActionState(async(previous:{error?:string;success?:string},form:FormData)=>{
  const result=await saveWatchlistGroup(previous,form);
  if(result.success&&!existing){setItems([]);setName("");setId(crypto.randomUUID());}return result;
 },{});
 const show=(button:HTMLButtonElement,item:WatchItem|null)=>{opener.current=button;setEditing(item);setPickerKey(k=>k+1);dialog.current?.showModal();};
 return <>
 <form action={action} className="account-form watch-group-editor" aria-busy={pending}>
 <fieldset disabled={pending}>
 <input type="hidden" name="id" value={id}/><input type="hidden" name="revision" value={existing?watch.revision:0}/><input type="hidden" name="items" value={JSON.stringify(items)}/>
 <label>Watchlist Name (Ex: Bariatric Codes, Dr. Kim’s Pref Card, etc)<input name="name" required minLength={2} maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></label>
 <div className="watch-sku-heading"><h3>Selected SKUs <small>({items.length}/100)</small></h3><button type="button" className="button secondary" disabled={items.length>=100} onClick={e=>show(e.currentTarget,null)}>+ Add SKU</button></div>
 {items.length===0?<p className="muted">Add products from the approved catalog to start your watchlist.</p>:<ul className="watch-sku-list">{items.map(item=>{const p=catalog.find(p=>p.id===item.product_id);return <li key={item.product_id}><div><strong>{p?describe(p):"Catalog product unavailable"}</strong><small>{item.min_price?`From $${item.min_price}`:"No minimum"} · {item.max_price?`Up to $${item.max_price}`:"No maximum"} per listed unit{item.negotiable==="yes"?" · Negotiable only":""}</small></div><div className="watch-sku-actions"><button type="button" className="text-link" aria-label={`Edit price settings for ${p?.catalog_number??"product"}`} onClick={e=>show(e.currentTarget,item)}>Edit</button><button type="button" className="text-link" aria-label={`Remove ${p?.catalog_number??"product"} from this watchlist`} onClick={()=>setItems(items.filter(i=>i.product_id!==item.product_id))}>Remove</button></div></li>;})}</ul>}
 <div className="watchlist-options"><label><input type="checkbox" name="enabled" value="yes" defaultChecked={watch.enabled}/> Watch for new listings</label><label><input type="checkbox" name="email_enabled" value="yes" disabled={!emailReady} defaultChecked={emailReady&&watch.email_enabled}/> Email me when a new listing matches</label></div>
 {!emailReady&&<p className="notice">Email delivery is not configured. You can still save a watchlist and review matches here.</p>}
 </fieldset>
 {state.error&&<p role="alert" className="error">{state.error}</p>}{state.success&&<p role="status" className="notice">{state.success}</p>}
 <button className="button primary" type="submit" disabled={pending||!items.length}>{pending?"Saving…":existing?"Save watchlist":"Create watchlist"}</button>
 </form>
 <dialog ref={dialog} className="profile-dialog watch-sku-dialog" aria-label={editing?"Edit SKU price settings":"Add SKU to watchlist"} onClose={()=>opener.current?.focus()}>
 <SkuPicker key={pickerKey} item={editing} product={catalog.find(p=>p.id===editing?.product_id)} filters={filters} selectedIds={items.filter(i=>i.product_id!==editing?.product_id).map(i=>i.product_id)} close={()=>dialog.current?.close()} add={(item,product)=>{setItems(previous=>editing?previous.map(i=>i.product_id===editing.product_id?item:i):[...previous,item]);setCatalog(previous=>[...previous.filter(p=>p.id!==product.id),product]);dialog.current?.close();}}/>
 </dialog>
 </>;
}
function SkuPicker({item,product,filters,selectedIds,close,add}:{item:WatchItem|null;product?:CatalogOption;filters:Filters;selectedIds:string[];close:()=>void;add:(item:WatchItem,product:CatalogOption)=>void}){
 const [query,setQuery]=useState(""),[maker,setMaker]=useState(""),[kind,setKind]=useState(""),[category,setCategory]=useState(""),[results,setResults]=useState<CatalogOption[]>([]),[selected,setSelected]=useState<CatalogOption|null>(product??null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[searched,setSearched]=useState(false);
 const request=useRef<AbortController|null>(null);
 async function search(){request.current?.abort();const current=new AbortController();request.current=current;setBusy(true);setMessage("");setResults([]);setSearched(false);
  try{const params=new URLSearchParams({q:query,manufacturer:maker,kind,category});const response=await fetch(`/api/watchlist-products?${params}`,{cache:"no-store",signal:current.signal});const data=await response.json();if(!response.ok||!Array.isArray(data.products))throw Error(data.error||"Unable to search the catalog.");if(!current.signal.aborted){setResults(data.products);setSearched(true);}}
  catch(error){if(!current.signal.aborted)setMessage((error as Error).message||"Catalog search unavailable. Please retry.");}finally{if(!current.signal.aborted)setBusy(false);}
 }
 return <form className="account-form" onSubmit={e=>{e.preventDefault();if(!selected)return;const data=new FormData(e.currentTarget),next:WatchItem={product_id:selected.id};for(const key of ["min_price","max_price","negotiable"] as const){const value=String(data.get(key)??"");if(value)next[key]=value;}add(next,selected);}}>
 <div className="watch-sku-heading"><h2>{item?"Edit SKU settings":"Add a SKU"}</h2><button type="button" className="dialog-close" onClick={close} aria-label="Close SKU selection">×</button></div>
 {!item&&<>
 <div className="form-grid watch-search-filters"><label>Manufacturer<select value={maker} onChange={e=>setMaker(e.target.value)}><option value="">All manufacturers</option>{filters.manufacturers.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label><label>Product Type<select value={kind} onChange={e=>setKind(e.target.value)}><option value="">All product types</option><option value="capital">Capital equipment</option><option value="disposable">Disposable</option><option value="unclassified">Unclassified</option></select></label><label>Procedure / category<select value={category} onChange={e=>setCategory(e.target.value)}><option value="">All procedures / categories</option>{filters.categories.map(c=><option key={c}>{c}</option>)}</select><small>Uses the product’s saved catalog category.</small></label></div>
 <button className="text-link" type="button" onClick={()=>{request.current?.abort();setQuery("");setMaker("");setKind("");setCategory("");setResults([]);setSelected(null);setMessage("");setSearched(false);setBusy(false);}}>Clear Filters</button>
 <label>Search Hospital2Hospital’s Product Catalog<input autoFocus type="search" maxLength={100} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Manufacturer, SKU or product description" onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();void search();}}}/></label><button className="button secondary" type="button" disabled={busy} onClick={()=>void search()}>{busy?"Searching…":"Search catalog"}</button>
 {message&&<p role="alert" className="error">{message}</p>}
 {searched&&<p role="status" className="muted">{results.length?`${results.length===50?"First 50":results.length} product${results.length===1?"":"s"} found. Select one below; refine your search for more results.`:"No products found. Try fewer filters or request a catalog addition."}</p>}
 <div className="watch-catalog-results" aria-label="Catalog search results">{results.map(p=><label key={p.id} className={selected?.id===p.id?"selected":""}><input type="radio" name="catalog_selection" checked={selected?.id===p.id} disabled={selectedIds.includes(p.id)} onChange={()=>setSelected(p)}/><span>{describe(p)}{selectedIds.includes(p.id)&&<small>Already in this watchlist</small>}</span></label>)}</div>
 <Link href="/products/submit">Don’t see your product? Request to add a product to the approved catalog</Link>
 </>}
 {selected&&<><p className="notice"><strong>{describe(selected)}</strong></p><WatchlistPrice criteria={item?{...item}:{}}/></>}
 <div className="profile-dialog-actions"><button className="button primary" type="submit" disabled={!selected||selectedIds.includes(selected?.id??"")}>{item?"Update SKU":"Add SKU"}</button><button className="button secondary" type="button" onClick={close}>Cancel</button></div>
 </form>;
}
export function RemoveWatchGroup({id,revision}:{id:string;revision:number}){return <details className="watch-delete"><summary>Delete watchlist</summary><ActionForm action={deleteWatchlistGroup} submit="Delete watchlist"><input type="hidden" name="id" value={id}/><input type="hidden" name="revision" value={revision}/><label><input type="checkbox" name="confirm" value="yes" required/> Remove this watchlist, its saved matches and queued watchlist emails.</label></ActionForm></details>;}
