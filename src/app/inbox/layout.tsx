import type {ReactNode} from "react";
import {SuppliesBackdrop} from "@/components/supplies-backdrop";

export default function InboxLayout({children}:{children:ReactNode}) {
 return <div className="messaging-page photo-page"><SuppliesBackdrop top/>{children}</div>;
}
