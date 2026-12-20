import Link from "next/link";
import {randomUUID} from "node:crypto";
import {requireUser,serviceError} from "@/lib/auth/server";
import {getAppMode} from "@/lib/app-mode";
import {inventoryFilters} from "@/lib/inventory/server";
import {emailDeliveryConfigured} from "@/lib/email-config";
import {WatchlistForm,type Watchlist} from "@/components/community-forms";
import {WatchGroupEditor,RemoveWatchGroup,type WatchGroup,type CatalogOption} from "@/components/watchlist-groups";
import {RefreshConversation} from "@/components/conversation-forms";
export default async function Page(){
 if(getAppMode()==="demo")return <div className="container page-section watchlist-page"><h1>Watchlists</h1><p>Persistent watchlists require connected mode. Demo inventory is fictional.</p></div>;
 const {supabase}=await requireUser();const [watches,matches,filters]=await Promise.all([
  supabase.from("watchlists").select("id,name,criteria,revision,enabled,email_enabled").order("created_at",{ascending:false}),
  supabase.from("watchlist_matches").select("id,watchlist_id,listing_id,product_name,catalog_number,created_at").order("created_at",{ascending:false}).limit(100),inventoryFilters(),
 ]);
 if(watches.error||matches.error)throw new Error(serviceError(watches.error??matches.error));
 const groups=(watches.data??[]) as (WatchGroup|Watchlist&{revision:number})[];
 const productIds=[...new Set(groups.flatMap(w=>Array.isArray(w.criteria.items)?w.criteria.items.map(i=>i.product_id):[]))];
 const products:CatalogOption[]=[];
 for(let offset=0;offset<productIds.length;offset+=100){
  const result=await supabase.from("products").select("id,name,catalog_number,manufacturer_id").in("id",productIds.slice(offset,offset+100));
  if(result.error)throw new Error(serviceError(result.error));
  products.push(...(result.data??[]).map(p=>({id:p.id,name:p.name,catalog_number:p.catalog_number,manufacturer:filters.manufacturers.find(m=>m.id===p.manufacturer_id)?.name??"Manufacturer unavailable"})));
 }
 const ready=emailDeliveryConfigured(),newId=randomUUID();
 return <div className="container page-section watchlist-page"><div className="section-heading"><h1>Watchlists</h1><RefreshConversation label="Refresh matches"/></div><p>Organize the products you need into named watchlists. Add multiple SKUs and set a price range for each. A new listing only needs to match one of your selected SKUs and that SKU’s price settings.</p><p className="muted">Watchlists belong to your individual account. Email alerts go to your confirmed account email when enabled. Existing inventory is not matched or emailed retrospectively.</p><div className="watchlist-browse"><Link className="button secondary" href="/marketplace">Browse current inventory</Link></div>
 <section className="panel watchlist-create"><h2>Create watchlist</h2><WatchGroupEditor key={newId} watch={{id:newId,name:"",revision:0,criteria:{items:[]},enabled:true,email_enabled:false}} products={[]} filters={filters} emailReady={ready}/></section>
 <section className="watchlist-active"><h2>Active Watchlists <small>({groups.length})</small></h2>{!groups.length&&<p>Your saved watchlists will appear here.</p>}
 {groups.map(w=>{const grouped=Array.isArray(w.criteria.items);const recent=matches.data?.filter(m=>m.watchlist_id===w.id)??[];return <details key={w.id} className="panel watch-group"><summary><span>{w.name}</span><small>{!w.enabled?"Paused":grouped?`${(w as WatchGroup).criteria.items.length} SKUs`:"Existing saved search"}{w.email_enabled?" · Email alerts on":""}</small></summary><div className="watch-group-body">
 {grouped?<WatchGroupEditor key={JSON.stringify(w)} watch={w as WatchGroup} products={products} filters={filters} emailReady={ready} existing/>:<><p className="notice">This existing saved search has been preserved with its original filters.</p><WatchlistForm key={JSON.stringify(w)} watch={w as Watchlist} manufacturers={filters.manufacturers} emailReady={ready} priceReady existing/><details className="legacy-convert"><summary>Replace this saved search with selected SKUs</summary><p>Add the products you want to monitor. Saving below replaces this watchlist’s previous search filters; its existing match history stays intact.</p><WatchGroupEditor key={JSON.stringify(w)+"convert"} watch={{...w,criteria:{items:[]}} as WatchGroup} products={[]} filters={filters} emailReady={ready} existing/></details></>}
 <RemoveWatchGroup id={w.id} revision={w.revision}/><h3>Recent matches</h3>{recent.length?recent.map(m=><p key={m.id}><Link href={`/listings/${m.listing_id}`}>{m.product_name} (view current availability)</Link> · CAT # {m.catalog_number} · {new Date(m.created_at).toISOString().slice(0,10)}</p>):<p className="muted">No recent matches yet.</p>}<small>Up to 100 recent matches across your watchlists. Historical listings may no longer be available.</small>
 </div></details>;})}</section>
 </div>;
}
