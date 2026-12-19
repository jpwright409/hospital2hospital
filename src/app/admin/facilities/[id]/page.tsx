import Link from "next/link";
import {notFound} from "next/navigation";
import {requirePlatformAdministrator,serviceError} from "@/lib/auth/server";
import {validUuid} from "@/lib/auth/policy";
import {OrganizationApplication} from "@/components/organization-application";
import {FacilityReviewForm} from "@/components/account-forms";
export default async function Page({params}:{params:Promise<{id:string}>}){
 const {supabase}=await requirePlatformAdministrator();const {id}=await params;if(!validUuid(id))notFound();
 const result=await supabase.from("facilities").select("id,name,city,state,status,facility_type,organization_type,facility_npi,review_reason,created_at").eq("id",id).maybeSingle();
 if(result.error)throw new Error(serviceError(result.error));const facility=result.data;if(!facility)notFound();
 return <div className="container page-section form-container"><Link className="text-link" href="/admin/products">Back to product approvals</Link><h2 className="facilitator-section-title">{facility.name}</h2><section className="panel"><h3>Facility profile</h3><p>{facility.city}, {facility.state}</p><p>Organization: {({healthcare:"Healthcare Facility",training:"Training Program",charity:"Charitable Organization"} as Record<string,string>)[facility.organization_type]}</p><p>Facility type: {facility.facility_type.replaceAll("_"," ")}</p><span className={`badge status-${facility.status}`}>{facility.status}</span>{facility.facility_npi&&<p>Facility NPI: {facility.facility_npi}</p>}{facility.review_reason&&<p className="pre-wrap">Review notes: {facility.review_reason}</p>}<OrganizationApplication id={id} admin/><FacilityReviewForm id={id} status={facility.status}/></section></div>;
}
