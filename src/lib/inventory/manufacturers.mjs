export function manufacturerNames(product){
 return product.associated_manufacturers?.length?product.associated_manufacturers.map(item=>item.name).join(' / '):product.manufacturer;
}
