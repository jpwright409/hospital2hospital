"use client";
import {useActionState,useEffect,useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {manageCatalogProduct,moderateMarketplaceListing} from "@/app/catalog-admin-actions";
import type {ActionState} from "@/app/auth/actions";
import type {CatalogReviewItem,MarketplaceReviewItem} from "@/lib/admin/review-types";

import {ProductManufacturers} from "./product-manufacturers";

type Review = {operation:string;requestId:string};
export function CatalogReviewActions({product,manufacturers}:{product:CatalogReviewItem;manufacturers:{id:string;name:string}[]}){
 const [review,setReview]=useState<Review|null>(null),[notice,setNotice]=useState("");
 return <><div className="review-row-actions">{product.archived_at?<button className="button secondary compact" onClick={()=>setReview({operation:"restore",requestId:crypto.randomUUID()})}>Restore</button>:<><button className="button secondary compact" onClick={()=>setReview({operation:"update",requestId:crypto.randomUUID()})}>Edit</button><button className="button danger compact" onClick={()=>setReview({operation:"archive",requestId:crypto.randomUUID()})}>Delete</button></>}</div>{notice&&<p className="notice" role="status">{notice}</p>}{review&&<ReviewDialog key={review.requestId} review={review} id={product.id} revision={product.revision} title={review.operation==="update"?"Edit approved product":review.operation==="archive"?"Delete product from catalog?":"Restore product?"} action={manageCatalogProduct} close={()=>setReview(null)} done={setNotice}>
  <p><strong>{product.name}</strong> · {product.manufacturer} · {product.catalog_number}</p>
  <p className="notice">This is a shared catalog record used by {product.listing_count} listing(s). Edits affect the product information on those listings. Deletion removes it from new selections and retains existing listings and history. Use Current Marketplace Listings to reject live stock.</p>
  {review.operation==="update"&&<div className="form-grid"><CatalogManufacturers product={product} manufacturers={manufacturers}/><label>Catalog / SKU<input name="catalog_number" required maxLength={100} defaultValue={product.catalog_number}/></label><label className="full">Product name<input name="name" required minLength={2} maxLength={180} defaultValue={product.name}/></label><label>Category<input name="category" required minLength={2} maxLength={100} defaultValue={product.category}/></label><label>Product type<select name="product_kind" defaultValue={product.product_kind??""}><option value="">Unclassified</option><option value="capital">Reusable/Capital Equipment</option><option value="disposable">Disposable supplies</option></select></label><label>GTIN (optional)<input name="gtin" maxLength={64} defaultValue={product.gtin??""}/></label><label className="full">Description<textarea name="description" rows={4} maxLength={4000} defaultValue={product.description}/></label></div>}
 </ReviewDialog>}</>;
}
export function MarketplaceReviewActions({listing}:{listing:MarketplaceReviewItem}){
 const [review,setReview]=useState<Review|null>(null),[notice,setNotice]=useState("");
 return <><div className="review-row-actions"><button className={`button ${listing.moderation_rejected?"secondary":"danger"} compact`} onClick={()=>setReview({operation:listing.moderation_rejected?"release":"reject",requestId:crypto.randomUUID()})}>{listing.moderation_rejected?"Clear rejection":"Reject listing"}</button></div>{notice&&<p className="notice" role="status">{notice}</p>}{review&&<ReviewDialog key={review.requestId} review={review} id={listing.id} revision={listing.revision} title={listing.moderation_rejected?"Clear listing rejection?":"Reject marketplace listing?"} action={moderateMarketplaceListing} close={()=>setReview(null)} done={setNotice}>
  <p><strong>{listing.name}</strong> · {listing.catalog_number}</p><p>{listing.facility_name} · {listing.facility_state}</p>
  <p className="notice">{listing.moderation_rejected?"Clearing the rejection does not republish this listing. The facility must review and republish it.":"The listing will be removed from the marketplace. Your reason will appear on the facility dashboard and in the notification email to the eligible lister, or the facility owner when needed."}</p>
 </ReviewDialog>}</>;
}
function ReviewDialog({review,id,revision,title,action,children,close,done}:{review:Review;id:string;revision:number;title:string;action:(previous:ActionState,form:FormData)=>Promise<ActionState>;children:React.ReactNode;close:()=>void;done:(message:string)=>void}){
 const dialog=useRef<HTMLDialogElement>(null),router=useRouter();
 const [state,formAction,pending]=useActionState(async(previous:ActionState,form:FormData)=>{const result=await action(previous,form);if(result.success){done(result.success);close();router.refresh();}return result;},{});
 useEffect(()=>{const node=dialog.current;node?.showModal();return()=>node?.close();},[]);
 const destructive=["reject","archive"].includes(review.operation);
 return <dialog ref={dialog} className="catalog-review-dialog" aria-label={title} onCancel={e=>{e.preventDefault();if(!pending)close();}}><h2>{title}</h2><form className="account-form" action={formAction} aria-busy={pending}><input type="hidden" name="id" value={id}/><input type="hidden" name="revision" value={revision}/><input type="hidden" name="request_id" value={review.requestId}/><input type="hidden" name="operation" value={review.operation}/><fieldset disabled={pending}>{children}{review.operation!=="update"&&<><label>Reason {review.operation==="reject"?"(shared with the facility)":"(required for the audit)"}<textarea name="reason" required minLength={10} maxLength={1000} rows={3}/></label><label className="review-confirm"><input type="checkbox" name="confirm" value="yes" required/><span>I reviewed this record and confirm this action.</span></label></>}</fieldset>{state.error&&<p className="error" role="alert">{state.error}</p>}<div className="profile-dialog-actions"><button className={`button ${destructive?"danger":"primary"}`} disabled={pending}>{pending?"Saving...":review.operation==="reject"?"Reject listing":review.operation==="archive"?"Delete product":review.operation==="restore"?"Restore product":review.operation==="release"?"Clear rejection":"Save changes"}</button><button className="button secondary" type="button" disabled={pending} onClick={close}>Cancel</button></div></form></dialog>;
}

function CatalogManufacturers({product,manufacturers}:{product:CatalogReviewItem;manufacturers:{id:string;name:string}[]}){
 const [primary,setPrimary]=useState(product.manufacturer_id);
 return <div className="full"><label>Primary manufacturer<select name="manufacturer_id" required value={primary} onChange={e=>setPrimary(e.target.value)}>{manufacturers.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label><ProductManufacturers manufacturers={manufacturers} primaryName={manufacturers.find(m=>m.id===primary)?.name??""} initialNames={product.associated_manufacturers?.filter(m=>m.id!==product.manufacturer_id).map(m=>m.name)??[]}/></div>;
}
