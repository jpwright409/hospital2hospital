"use server";
import sharp from "sharp";
import {revalidatePath} from "next/cache";
import {requireUser,serviceError} from "@/lib/auth/server";
import {validUuid} from "@/lib/auth/policy";
import type {ActionState} from "./auth/actions";

export async function uploadOrganizationProof(_state:ActionState,form:FormData):Promise<ActionState>{
 const id=String(form.get("facility_id")??""),file=form.get("proof");
 if(!validUuid(id)||!(file instanceof File)||file.size<1||file.size>3000000||!["application/pdf","image/jpeg","image/png"].includes(file.type))return {error:"Choose one PDF, JPEG or PNG document up to 3 MB."};
 try{
  const {supabase}=await requireUser();
  let bytes=Buffer.from(await file.arrayBuffer());
  if(file.type==="application/pdf"){
   if(!bytes.subarray(0,8).toString("ascii").startsWith("%PDF-")||!bytes.subarray(-2048).toString("ascii").includes("%%EOF"))return {error:"This file does not appear to be a complete PDF."};
  }else{
   const image=sharp(bytes,{limitInputPixels:20000000,animated:false});const meta=await image.metadata();
   if((meta.pages??1)>1||!(["jpeg","png"].includes(meta.format??"")))return {error:"Choose a still JPEG or PNG image."};
   bytes=Buffer.from(await (file.type==="image/png"?image.png():image.jpeg()).toBuffer());
   if(bytes.length>3000000)return {error:"The processed image exceeds 3 MB. Please choose a smaller image."};
  }
  const reservation=await supabase.rpc("reserve_organization_proof",{p_facility_id:id,p_mime:file.type,p_size:bytes.length});
  if(reservation.error)return {error:serviceError(reservation.error)};
  const upload=await supabase.storage.from("organization-proofs").upload(reservation.data.object_path,bytes,{contentType:file.type,upsert:false});
  if(upload.error)return {error:"Document upload failed. Retry with the same document."};
  const finish=await supabase.rpc("finish_organization_proof",{p_id:reservation.data.id});
  if(finish.error)return {error:serviceError(finish.error)};
  revalidatePath("/account");revalidatePath("/admin/facilities");
  return {success:"Private proof uploaded. Your application is awaiting facilitator review."};
 }catch(error){return {error:serviceError(error)};}
}
