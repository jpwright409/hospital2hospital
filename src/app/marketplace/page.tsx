import { Marketplace } from "@/components/marketplace";
import { ConnectedMarketplace } from "@/components/connected-inventory";
import { getAppMode } from "@/lib/app-mode";
import { type SearchParams } from "@/lib/inventory/types";
import Link from "next/link";
export default async function Page({searchParams}: {searchParams: Promise<SearchParams>}) {
 const params = await searchParams;
 return <div className="marketplace-page"><div className="marketplace-resource-bar"><nav className="container marketplace-resource-links" aria-label="Facility resources">
  <Link href="/cost-savings">Cost Savings Ideas</Link>
  <Link href="/our-partners#dme-partners">DME Partnerships</Link>
  <Link href="/our-partners#charity-partners">Charity Partners</Link>
 </nav></div>{getAppMode() === "connected" ? <ConnectedMarketplace params={params}/> : <Marketplace params={params}/>}</div>;
}
