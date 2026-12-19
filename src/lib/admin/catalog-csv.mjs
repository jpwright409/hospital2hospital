const fields=[['id','Product ID'],['catalog_number','Catalog / SKU'],['name','Product Name'],['description','Description'],['category','Category'],['manufacturer','Primary Manufacturer'],['additional_manufacturers','Additional Manufacturers'],['product_kind','Product Type'],['gtin','GTIN'],['reference_source','Reference Source'],['status','Catalog Status'],['revision','Revision'],['created_at','Created At'],['updated_at','Updated At'],['archived_at','Archived At']];
export function csvCell(value){
 let text=String(value??'');
 if(/^[\s\uFEFF]*[=+\-@]/.test(text))text="'"+text;
 return '"'+text.replaceAll('"','""')+'"';
}
export const catalogCsvHeader='\uFEFF'+fields.map(([,label])=>csvCell(label)).join(',')+'\r\n';
export function catalogCsvRows(products){
 return products.map(product=>{
  const row={...product,additional_manufacturers:product.associated_manufacturers?.filter(m=>!m.primary).map(m=>m.name).join(' / ')??'',product_kind:product.product_kind==='capital'?'Reusable/Capital Equipment':product.product_kind==='disposable'?'Disposable supplies':'Unclassified',status:product.archived_at?'Archived':'Available'};
  return fields.map(([key])=>csvCell(row[key])).join(',')+'\r\n';
 }).join('');
}
