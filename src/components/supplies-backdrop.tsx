import Image from "next/image";
import supplies from "../../public/backgrounds/surgery-supplies.webp";

export function SuppliesBackdrop({top=false}:{top?:boolean}) {
 return <div className={`supplies-backdrop${top?" supplies-backdrop-top":""}`} aria-hidden="true">
  <Image src={supplies} alt="" fill sizes="100vw" loading={top?"eager":"lazy"}/>
 </div>;
}
