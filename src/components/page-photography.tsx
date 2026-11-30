import Image from "next/image";
import tools from "../../public/backgrounds/surgery-tools.webp";
import operatingRoom from "../../public/backgrounds/surgery-1.webp";
import supplies from "../../public/backgrounds/surgery-supplies-2.webp";
import procedure from "../../public/backgrounds/surgery-2.webp";

export function PagePhotography({kind}:{kind:"welcome"|"marketplace"}) {
 const photos=kind==="welcome"?[tools,operatingRoom]:[supplies,procedure];
 return <div className={`page-photography page-photography-${kind}`} aria-hidden="true">
  {photos.map((photo,index)=><div className={`page-photo page-photo-${index+1}`} key={photo.src}>
   <Image src={photo} alt="" fill sizes={kind==="welcome"?"(max-width: 700px) 100vw, 60vw":"100vw"} loading={kind==="welcome"||index===0?"eager":"lazy"}/>
  </div>)}
 </div>;
}
