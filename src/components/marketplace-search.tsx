"use client";
import {states,expirationStatuses} from "@/lib/inventory/filters.mjs";
import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import {createPortal} from "react-dom";
import { procedures, type InventoryQuery } from "@/lib/inventory/types";
const desktopFilterQuery="(min-width: 1100px) and (hover: hover) and (pointer: fine)";
function subscribeDesktop(callback:()=>void){const media=matchMedia(desktopFilterQuery);media.addEventListener("change",callback);return()=>media.removeEventListener("change",callback);}
const desktopSnapshot=()=>matchMedia(desktopFilterQuery).matches;
const serverSnapshot=()=>false;

type Options = { categories: string[]; manufacturers: { id: string; name: string }[]; facilities: { id: string; name: string }[] };
export function MarketplaceSearch({ query, filters, path, demo=false }: { query: InventoryQuery; filters: Options; path: string; demo?:boolean }) {
 const [search, setSearch] = useState(query.q);
 const [session, setSession] = useState(0);
 const dialog = useRef<HTMLDialogElement>(null);
 const trigger = useRef<HTMLButtonElement>(null);
 const desktopRail=useSyncExternalStore(subscribeDesktop,desktopSnapshot,serverSnapshot)&&path==="/marketplace";
 const [railOpen,setRailOpen]=useState(false);
 const railTrigger=useRef<HTMLButtonElement>(null),suppressHover=useRef(false);
 const panelId=useId();
 useEffect(()=>{if(desktopRail)dialog.current?.close();},[desktopRail]);
 function openRail(){if(!railOpen){setSession(v=>v+1);setRailOpen(true);}}
 function closeFilters(){
  if(desktopRail){suppressHover.current=true;setRailOpen(false);railTrigger.current?.focus();}
  else dialog.current?.close();
 }
 const filterForm=(<form key={session} action={path}><h2>Filter inventory</h2><input type="hidden" name="q" value={search}/><div className="inventory-filter-grid">
    <label>Category<select name="category" defaultValue={query.category}><option value="">All categories</option>{filters.categories.map(c => <option key={c}>{c}</option>)}</select></label>
    <label>Manufacturer<select name="manufacturer" defaultValue={query.manufacturer}><option value="">All manufacturers</option>{filters.manufacturers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
    <label>Facility<select name="seller_facility" defaultValue={query.seller_facility}><option value="">All facilities</option>{filters.facilities.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
    {!demo && <label>Procedure<select name="procedure" defaultValue={query.procedure}><option value="">All procedures</option>{procedures.map(p => <option key={p}>{p}</option>)}</select></label>}
    {!demo && <label>Product type<select name="kind" defaultValue={query.kind}><option value="">All types</option><option value="capital">Capital equipment</option><option value="disposable">Disposable</option></select></label>}
    <StateFilter selected={query.states??[]}/><label>Expiration Status<select name="expiration_status" defaultValue={query.expiration_status??""}><option value="">Any expiration status</option>{expirationStatuses.map(s=><option key={s.value} value={s.value}>{s.label}</option>)}</select><small>Short-date includes today through exactly 12 months. Items without an expiration date appear only with Any expiration status.</small></label>
    <label>Sort<select name="sort" defaultValue={query.sort}><option value="newest">Newest first</option><option value="price_low">Price: low to high</option><option value="price_high">Price: high to low</option></select></label>
   </div><div className="profile-dialog-actions"><button className="button primary">Apply filters</button><button className="button secondary" type="button" onClick={closeFilters}>Cancel</button></div></form>);
 const applied = { category: query.category, manufacturer: query.manufacturer, seller_facility: query.seller_facility, procedure: query.procedure, kind: query.kind, expiration_status: query.expiration_status??"", sort: query.sort };
 return <div className="inventory-search-form">
  <form action={path}><div className="search"><input aria-label="Search inventory" name="q" type="search" maxLength={200} value={search} onChange={e => setSearch(e.target.value)} placeholder="Catalog number, manufacturer, or product name"/><button className="button primary">Search inventory</button></div>{(query.states??[]).map(state=><input key={state} type="hidden" name="states" value={state}/>)}{Object.entries(applied).map(([name,value]) => value && <input key={name} type="hidden" name={name} value={value}/>)}</form>
  <div className="inventory-filter-actions">{!desktopRail&&<button ref={trigger} className="button secondary show-filters-button" type="button" onClick={() => { setSession(v => v + 1); dialog.current?.showModal(); }}>Show filters</button>}<Link className="button secondary" href={search ? `${path}?q=${encodeURIComponent(search)}` : path}>Clear filters</Link><Link className="button secondary" href="/watchlist">Watchlist</Link></div>
  {desktopRail&&createPortal(<aside className="marketplace-filter-rail" aria-label="Inventory filters" onPointerEnter={event=>{if(event.pointerType==="mouse"&&!suppressHover.current)openRail();}} onPointerLeave={()=>{suppressHover.current=false;}} onKeyDown={event=>{if(event.key==="Escape"&&railOpen){event.preventDefault();closeFilters();}}}>
   <button ref={railTrigger} type="button" className="filter-rail-tab" aria-expanded={railOpen} aria-controls={panelId} onClick={()=>{if(railOpen)closeFilters();else openRail();}}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 6h16M7 12h10M10 18h4"/></svg><span>Filters</span></button>
   {railOpen&&<section className="marketplace-filter-drawer" id={panelId} aria-label="Marketplace filters"><button className="filter-close" type="button" aria-label="Close filters" onClick={closeFilters}>&times;</button>{filterForm}</section>}
  </aside>,document.body)}
  <dialog ref={dialog} className="marketplace-filter-dialog" aria-label="Marketplace filters" onClose={() => trigger.current?.focus()}>
   {!desktopRail&&filterForm}
  </dialog>
 </div>;
}

function StateFilter({selected}:{selected:string[]}) {
 const [chosen,setChosen]=useState(selected);
 return <div className="state-filter"><span>Location / states</span><details><summary>{chosen.length?`${chosen.length} state${chosen.length===1?"":"s"} selected`:"All states"}</summary><div className="state-filter-options">{states.map(s=><label key={s.code}><input type="checkbox" name="states" value={s.code} checked={chosen.includes(s.code)} onChange={e=>setChosen(previous=>e.target.checked?[...previous,s.code]:previous.filter(v=>v!==s.code))}/>{s.name} ({s.code})</label>)}</div></details><small>Select one or more states; leave unchecked for all states.</small></div>;
}
