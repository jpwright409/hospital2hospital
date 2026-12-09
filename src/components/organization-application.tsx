import {createClient} from "@/lib/supabase/server";
import {serviceError} from "@/lib/auth/server";
import {OrganizationProofForm} from "./organization-proof-form";
export async function OrganizationApplication({id,admin=false,pending=false}:{id:string;admin?:boolean;pending?:boolean}){
 const client=await createClient();const {data,error}=await client.rpc("organization_application",{p_facility_id:id});
 if(error)throw new Error(serviceError(error));if(!data)return null;
 let url:string|undefined;
 if(data.proof_path){const signed=await client.storage.from("organization-proofs").createSignedUrl(data.proof_path,60,{download:true});if(signed.error)throw new Error(serviceError(signed.error));url=signed.data?.signedUrl;}
 return <><div className="organization-application"><p><strong>Organization type:</strong> {({healthcare:"Healthcare Facility",training:"Training Program",charity:"Charitable Organization"} as Record<string,string>)[data.organization_type]}</p><p>{data.street_address} · {data.postal_code}</p>{data.ein&&<p>EIN: {data.ein}</p>}{url&&<a href={url} target="_blank" rel="noopener noreferrer" className="text-link">Download private proof document</a>}{admin&&data.organization_type!=="healthcare"&&!url&&<p className="notice">Required proof has not been uploaded. Approval is blocked.</p>}{admin&&data.terms&&<details><summary>Registration declaration record</summary><p>{data.terms.display_name} · {data.terms.email}</p><p>{data.terms.accepted_at} · {data.terms.terms_version}</p><p>{data.terms.certification}</p><p>Displayed terms: {data.terms.terms_content}</p><p>{data.terms.ip_note}</p></details>}</div>{!admin&&pending&&data.organization_type!=="healthcare"&&<OrganizationProofForm id={id} kind={data.organization_type} ready={data.proof_ready}/>}</>;
}
