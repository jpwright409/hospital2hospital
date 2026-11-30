import { Dashboard } from "@/components/marketplace";
import { ConnectedDashboard } from "@/components/connected-inventory";
import { getAppMode } from "@/lib/app-mode";
import { type SearchParams } from "@/lib/inventory/types";
import {SuppliesBackdrop} from "@/components/supplies-backdrop";
export default async function Page({searchParams}: {searchParams: Promise<SearchParams>}) {
 return <div className="dashboard-page photo-page"><SuppliesBackdrop top variant="shelves"/>{getAppMode() === "connected" ? <ConnectedDashboard params={await searchParams}/> : <Dashboard/>}</div>;
}
