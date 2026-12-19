import Link from "next/link";
import {requirePlatformAdministrator,serviceError} from "@/lib/auth/server";
import {ProductRequestCard} from "@/components/product-request-card";
import type {ProductSubmission} from "@/components/product-forms";
export default async function Page({searchParams}:{searchParams:Promise<{page?:string;status?:string}>}){
 const {supabase}=await requirePlatformAdministrator();const params=await searchParams;const page=params.page&&/^\d+$/.test(params.page)?Math.min(100000,Math.max(1,Number(params.page))):1;const status=["pending","approved","rejected"].includes(params.status??"")?params.status!:"pending";
 const result=await supabase.rpc("product_submission_review_queue",{p_status:status,p_page:page});if(result.error)throw new Error(serviceError(result.error));
 const items=result.data.items as ProductSubmission[];
 return <div className="container page-section form-container"><h2 className="facilitator-section-title">Product approvals</h2><p>Review and edit proposed catalog references before deciding. Approval adds a catalog option without creating inventory or overwriting an existing product.</p><nav className="approval-tabs" aria-label="Product request status">{["pending","approved","rejected"].map(s=><Link className={`button ${s===status?"primary":"secondary"}`} key={s} href={`/admin/products?status=${s}`}>{s}</Link>)}</nav>{items.map(s=><ProductRequestCard key={`${s.id}-${s.revision}`} submission={s}/>)}{!items.length&&<p className="notice">No {status} submissions.</p>}<nav className="inventory-pagination" aria-label="Product approval pages">{page>1&&<Link href={`/admin/products?status=${status}&page=${page-1}`}>Previous</Link>}<span>Page {page}</span>{page*20<result.data.total&&<Link href={`/admin/products?status=${status}&page=${page+1}`}>Next</Link>}</nav></div>;
}
