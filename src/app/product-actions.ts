"use server";
import {revalidatePath} from "next/cache";
import {authenticatedClient,requirePlatformAdministrator,serviceError} from "@/lib/auth/server";
import {getAppMode} from "@/lib/app-mode";
import type {ActionState} from "./auth/actions";
const field=(form:FormData,key:string)=>String(form.get(key)??"").trim();
export type DuplicateProduct={id:string;name:string;catalog_number:string;manufacturer:string};
export type ProductSubmissionState=ActionState&{duplicates?:DuplicateProduct[]};
export async function submitProduct(_state:ProductSubmissionState,form:FormData):Promise<ProductSubmissionState>{
 try{
  if(getAppMode()!=="connected")return {error:"Connected inventory is required."};
  const {supabase,user}=await authenticatedClient();if(!user?.email_confirmed_at)return {error:"Sign in with a confirmed account to submit a product."};
  const product=Object.fromEntries(["manufacturer","catalog_number","name","category","description","product_kind"].map(key=>[key,field(form,key)]));
  const duplicates=await supabase.rpc("product_submission_duplicates",{p_facility_id:field(form,"facility_id"),p_manufacturer:product.manufacturer,p_catalog:product.catalog_number});
  if(duplicates.error)return {error:serviceError(duplicates.error)};
  if(duplicates.data?.length&&form.get("duplicate_acknowledged")!=="yes")return {error:"This product already exists. Use the catalog product below, or confirm that you want to submit this request anyway.",duplicates:duplicates.data};
  const result=await supabase.rpc("submit_product_reference",{p_id:field(form,"id"),p_facility_id:field(form,"facility_id"),p_product:{...product,additional_manufacturer_names:form.getAll("additional_manufacturer_names").map(String),duplicate_acknowledged:form.get("duplicate_acknowledged")==="yes"}});
  if(result.error)return {error:serviceError(result.error)};revalidatePath("/products/submit");revalidatePath("/admin/products");return {success:"Product submitted for administrator approval. It will appear in the product dropdown after approval."};
 }catch{return {error:"Product submission failed. Check your session and retry."};}
}
export async function reviewProduct(_state:ActionState,form:FormData):Promise<ActionState>{
 const {supabase}=await requirePlatformAdministrator();
 const result=await supabase.rpc("review_product_reference",{p_id:field(form,"id"),p_revision:Number(field(form,"revision")),p_decision:field(form,"decision"),p_note:field(form,"note")});
 if(result.error)return {error:serviceError(result.error)};
 for(const path of ["/admin/products","/products/submit","/listings/new"])revalidatePath(path);
 return {success:result.data?"Approved product is now available in the catalog. Existing shared records were preserved.":"Product submission rejected."};
}

export async function editProductSubmission(_state:ActionState,form:FormData):Promise<ActionState>{
 const {supabase}=await requirePlatformAdministrator();
 const product=Object.fromEntries(["manufacturer","catalog_number","name","category","product_kind"].map(key=>[key,field(form,key)]));
 const result=await supabase.rpc("edit_product_submission",{p_id:field(form,"id"),p_revision:Number(field(form,"revision")),p_product:{...product,additional_manufacturer_names:form.getAll("additional_manufacturer_names").map(String)}});
 if(result.error)return {error:serviceError(result.error)};revalidatePath("/admin/products");revalidatePath("/products/submit");return {success:"Request updated. Review the saved details, then approve or reject it."};
}
export async function archiveProductSubmission(_state:ActionState,form:FormData):Promise<ActionState>{
 const {supabase}=await requirePlatformAdministrator();if(form.get("confirm")!=="yes")return {error:"Confirm removal of the rejected request."};
 const result=await supabase.rpc("archive_product_submission",{p_id:field(form,"id"),p_revision:Number(field(form,"revision"))});
 if(result.error)return {error:serviceError(result.error)};revalidatePath("/admin/products");revalidatePath("/products/submit");return {success:"Rejected request removed from the list. Review history and catalog products were retained."};
}
