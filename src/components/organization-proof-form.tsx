"use client";
import {ActionForm} from "./account-forms";
import {uploadOrganizationProof} from "@/app/organization-actions";
import {useState} from "react";
export function OrganizationProofForm({id,kind,ready}:{id:string;kind:string;ready:boolean}){
 const [error,setError]=useState("");
 return <section className="panel"><h2>{kind==="training"?"Proof of Accreditation":"Proof of IRS Determination"}</h2><p>{ready?"Your private document is available for facilitator review. You may replace it while your application is pending.":"Upload your required private document to complete this application."}</p><ActionForm action={uploadOrganizationProof} submit={ready?"Replace proof document":"Upload proof document"}><input type="hidden" name="facility_id" value={id}/><label>Document (PDF, JPEG or PNG; up to 3 MB)<input name="proof" type="file" accept="application/pdf,image/jpeg,image/png" required onChange={event=>{if((event.target.files?.[0]?.size??0)>3000000){event.target.value="";setError("Choose a document up to 3 MB.");}else setError("");}}/></label>{error&&<p className="error" role="alert">{error}</p>}</ActionForm></section>;
}
