export type ListingActionKind="edit"|"pause"|"publish"|"sold"|"delete";

export function ListingActionIcon({kind}:{kind:ListingActionKind}) {
 const paths={
  edit:<><path d="m15 4 5 5M4 20l4-1 12-12a2.1 2.1 0 0 0-5-3L3 16l-1 5Z"/></>,
  pause:<><rect x="5" y="4" width="5" height="16" rx="1"/><rect x="14" y="4" width="5" height="16" rx="1"/></>,
  publish:<><path d="m9 5 11 7-11 7Z"/></>,
  sold:<><path d="M20 13 12 21 3 12V3h9l8 8a1.4 1.4 0 0 1 0 2Z"/><circle cx="7.5" cy="7.5" r="1"/><path d="m10 13 2 2 4-4"/></>,
  delete:<><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/></>,
 };
 return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]}</svg>;
}
