import Image from "next/image";
import supplies from "../../public/backgrounds/surgery-supplies.webp";
import shelves from "../../public/backgrounds/surgery-supplies-2.webp";

export function SuppliesBackdrop({top=false,variant="supplies"}:{top?:boolean;variant?:"supplies"|"shelves"}) {
 return <div className={`supplies-backdrop${top?" supplies-backdrop-top":""}`} aria-hidden="true">
  <Image src={variant==="shelves"?shelves:supplies} alt="" fill sizes="100vw" loading={top?"eager":"lazy"}/>
 </div>;
}
