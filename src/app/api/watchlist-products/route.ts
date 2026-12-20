import {requireUser} from "@/lib/auth/server";
import {catalogProducts} from "@/lib/inventory/server";
import {validUuid} from "@/lib/auth/policy";
const headers={"Cache-Control":"private, no-store","Vary":"Cookie"};
export async function GET(request:Request) {
 try {
  await requireUser();
  const params=new URL(request.url).searchParams,query=params.get("q")??"",manufacturer=params.get("manufacturer")??"",kind=params.get("kind")??"",category=params.get("category")??"";
  if(query.length>100||category.length>100||(manufacturer&&!validUuid(manufacturer))||!["","capital","disposable","unclassified"].includes(kind))return Response.json({error:"Choose valid filters and search with 100 characters or fewer."},{status:400,headers});
  const products=await catalogProducts(query,manufacturer,kind,category);
  return Response.json({products:products.map(p=>({id:p.id,name:p.name,catalog_number:p.catalog_number,manufacturer:p.manufacturer}))},{headers});
 } catch {return Response.json({error:"Sign in and retry the catalog search."},{status:503,headers});}
}
