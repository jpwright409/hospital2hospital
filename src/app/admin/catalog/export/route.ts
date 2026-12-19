import {authenticatedClient} from "@/lib/auth/server";
import {catalogCsvHeader,catalogCsvRows} from "@/lib/admin/catalog-csv.mjs";
export const dynamic="force-dynamic";
export const runtime="nodejs";
const privateHeaders={"Cache-Control":"private, no-store","Vary":"Cookie"};
export async function GET(){
 try{
  const {supabase,user}=await authenticatedClient();
  if(!user?.email_confirmed_at)return Response.json({error:"Sign in with a confirmed administrator account."},{status:401,headers:privateHeaders});
  const first=await supabase.rpc("admin_catalog_export",{p_after:null,p_limit:250});
  if(first.error)return Response.json({error:"The catalog export is unavailable. Check administrator access and retry."},{status:first.error.code==="42501"?403:503,headers:privateHeaders});
  if(!Array.isArray(first.data))throw new Error("Invalid export response");
  const encoder=new TextEncoder();let batch=first.data,header=true,done=false;
  const stream=new ReadableStream<Uint8Array>({async pull(controller){
   try{
    if(done){controller.close();return;}
    const chunk=(header?catalogCsvHeader:"")+catalogCsvRows(batch);header=false;
    if(chunk)controller.enqueue(encoder.encode(chunk));
    if(batch.length===0){done=true;controller.close();return;}
    const cursor=batch[batch.length-1].id;
    const next=await supabase.rpc("admin_catalog_export",{p_after:cursor,p_limit:250});
    if(next.error||!Array.isArray(next.data))throw new Error("Catalog export interrupted. Please retry.");
    batch=next.data;
   }catch{done=true;controller.error(new Error("Catalog export interrupted. Please retry."));}
  },cancel(){done=true;}});
  const date=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Chicago",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  return new Response(stream,{headers:{...privateHeaders,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":`attachment; filename="h2h-products-${date}.csv"`,"X-Content-Type-Options":"nosniff"}});
 }catch{return Response.json({error:"The catalog export could not be started. Sign in again and retry."},{status:503,headers:privateHeaders});}
}
