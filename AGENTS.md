<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Hospital2Hospital development

- Stack: Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4. Use the installed Next.js docs linked above before changing routing or rendering.
- Scope: free B2B facility connection marketplace. Homepage, catalog search/filters, listing detail, saved listings, seller dashboard, create/edit listings, and facility purchase-offer coordination. No payments, carts, carrier APIs, label purchases or fees. Shipping is a manual external-carrier handoff.
- Demo facilities and stock are fictional; connected onboarding records are separate account data. Workbook product examples are catalog references, not available inventory. Inquiries are local demo records, never delivered. Connected mode implements confirmed-email accounts and manually approved facilities; demo mode has no authentication. Connected inventory is Supabase-backed; Phase 3 adds private listing photos and facility conversations.
- Canonical products live separately from listings. Normalize manufacturer plus catalog number (trim, collapse whitespace, lowercase in SQL); demo uses productKey. Do not overwrite shared product data when editing a listing.
- Data adapters: src/lib/repository.ts is strictly demo-only with localStorage key hospital2hospital.demo.v1. Connected reads use src/lib/inventory/server.ts; writes use src/app/inventory-actions.ts and guarded SQL RPCs. Server Components provide asynchronous rendering, loading/error boundaries, and URL-based filters. Never render seed stock in connected mode.
- Brand colors are centralized in `src/app/globals.css` root tokens. Illustrations are original inline SVG placeholders. Do not use RevMed branding or assets.
- Commands from this directory: `npm run dev` (local development), `npm run lint`, `npm run build`, `npm start` (production server after build).
- See README.md for workflow checks. Run lint and production build before completing changes. Local demo changes persist only in the same browser and origin; use dashboard demo data controls to reset.

## Supabase account phase

- Follow SUPABASE_SETUP.md. The installed Next.js version is 16.3.8; cookie refresh uses src/proxy.ts and @supabase/ssr. Reinspect the installed version before upgrading conventions.
- Explicit NEXT_PUBLIC_APP_MODE controls demo/connected behavior. Never silently fall back after an account-service failure. Block connected demo inventory writes and inquiries in UI and repository.
- Ordinary clients use only project URL + publishable key. Never introduce a privileged application key for account or facility operations.
- All facility/membership privileged changes go through constrained RPCs, with RLS enabled as tables are introduced. Authorize using live membership/facility rows and verified Auth identity, never signup metadata or selected facility IDs alone.
- Platform administration is separate, private, and manually bootstrapped. Never automatically promote the first user. No existing-facility join or membership-role-management API exists in this phase.
- Migrations live in supabase/migrations. Do not apply remote migrations or deploy without user authorization. npm test executes the actual migrations/RLS in local PGlite with mocked Supabase Auth contracts; it never connects a remote project.
- Run npm test, npm run lint, and npm run build. Document live email/Auth tests separately from locally simulated tests.

## Connected inventory phase

- Migrations 003/004 introduce canonical manufacturers/products, facility listings, user-owned saves, RLS, guarded mutations, safe public projections and search. Only approved active owners (matching facility ownership) and inventory editors may write stock. Facility administrator membership alone is not an inventory editing role.
- No ordinary INSERT/UPDATE/DELETE grants on shared products or inventory. Product resolution and listing creation are transactional RPCs. Listing product/facility identity is immutable; edits use an expected revision to reject stale changes.
- Public facilities expose only id, name, city, state and type through marketplace_facility. Private tables remain protected. Saved records are owned by auth.uid(), independent of selected facility.
- Visitor-facing inventory cards, listing details and welcome previews display state only; keep city in stored facility data and private account/editor/admin views. Conversation/inbox views currently show names without locations. This display rule does not remove city from existing public database projections or change location-search semantics. Inventory cards reserve two title lines and a consistent card height; preserve full titles on detail pages and in accessible link text.
- Quantity counts each/box/case/pack; units_per_package describes individual items; price_usd is USD per quantity unit. No totals, purchases or payments.
- npm run catalog:dry-run reads the reference workbook with Node built-ins, deduplicates normalized manufacturer/catalog identity, and never connects a service. Generate operator-only idempotent SQL with node scripts/catalog-import.mjs --output-sql <new-file.sql>. Never infer facility stock or prices from references.
- npm test includes real SQL/RLS authorization tests and import replay in PGlite, not live-project checks. See SUPABASE_SETUP.md for manual Phase 2 verification.

## Photos and conversations (Phase 3)

- Migrations 005/006 add RLS metadata, a private listing-photos bucket, restricted Storage policies, conversations/messages/read cursors and guarded RPCs. Never apply hosted migrations or configure hosted services automatically.
- Photos: six pending/ready slots per listing, 3 MB (3,000,000 bytes) input limit, JPEG/PNG/WebP only. Sharp performs full decode/re-encode to WebP, strips metadata, caps 20 megapixels and stores at most 2400px per side. SVG and animation are rejected.
- Ordinary user Storage uploads require an exact DB reservation owned by an eligible listing facility; they cannot overwrite objects or publish raw bytes. The photo pipeline uses server-only SUPABASE_SECRET_KEY for validation finalization and narrowly journaled compensation/cleanup; ordinary conversations/account/inventory operations remain publishable-client operations. The separate privileged user-administration exception is documented below. This key maps to service_role; never expose it or forward user cookies to the admin client.
- Sign private photo reads with the caller publishable-key client and current RLS (including anonymous public inventory). URLs expire after 60 seconds; previous bearer URLs may remain usable until expiry. Do not cache signing results or proxy images through shared caches.
- Cleanup only claims exact pending/deleting photo records. Remove via Storage API, then finish DB cleanup. Never delete bucket contents, unknown paths, ready photos, or Storage metadata directly. Operator script: node --env-file=.env.local scripts/photo-cleanup.mjs (read-only remote inspection); --execute explicitly removes claimed stale records. Do not run either against a hosted project during implementation.
- Conversations: confirmed active owner/administrator/inventory_editor members, both participant facilities approved, no viewer or platform-admin override. Seller derives from the listing; forbid self-facility inquiries. Existing threads retain safe product/status context after stock is sold.
- Messages: plain text 1-4000 chars, immutable participants/authorship, stable client request UUIDs, transactional first message and DB rate limits (20/minute, 200/hour per user; 100/minute, 1000/hour per facility). Inbox has 20 threads/page and history has 30 messages/page. Read cursors are per user, never shared across a facility. Refresh manually; no Realtime, attachments or notifications.
- Local tests model Supabase Auth/Storage contracts while executing real SQL/RLS, decode real images, and mock upload failures. They do not test hosted Storage bytes/signatures/expiry. Follow the separate live checklist in SUPABASE_SETUP.md.

## Shared facility messaging (October 11)

- Migration 007 adds caller-only message facility summaries and a guarded approved messaging facility selector. Inbox/history remain facility-shared; read cursors stay personal. Contact Seller should open an existing facility thread. Conversations are coordination, not inventory reservations or purchases.
- The connected shared header bell polls personal counts across eligible facilities every 30 seconds in visible tabs. API responses are private no-store; use ordinary verified Auth/RLS, never the photo secret. Preserve explicit unavailable/error states. No email notifications or Realtime.
- Switching messaging facility updates the existing account selection; reject stale composers if their rendered facility differs from the live selection. Never permit arbitrary membership joins or viewer messaging through this switcher.

## Saved listing notifications

- Migration 008 adds saved_listing_updates with immediate RLS, transactional listing-update fanout and caller-owned bounded read RPCs. Never insert notifications only in application code; direct guarded inventory RPCs must also trigger them.
- Only public/currently or formerly active approved stock produces events. Inactive/sold transitions expose status alone; private edits and suspended facilities cannot leak quantity/price. Notes are a generic change flag. Historical public snapshots remain account-private; listing links require current public visibility.
- The bell opens /notifications and combines unread message plus saved-update counts. Saves/notification read status are user-owned, independent of facility selection. Removing a save purges its history; no retrospective events. No email, Realtime, photo-change or reference-product alerts.

## Owner feedback additions

- Migrations 009-011 extend types, private backup/opt-in business contacts, negotiable prices, facility-owned procedure and capital/disposable classification, soft deletion, user-private watchlists/referrals and private transactional email outbox. Keep all RLS/grants/live checks intact; new fields never allow shared reference overwrite or membership/ownership changes.
- Ordinary account/watch/referral/inventory operations use publishable clients. Only scripts/email-worker.mjs uses a dedicated SUPABASE_EMAIL_SECRET_KEY. Email defaults disabled; default worker invocation is local config-only, --execute connects/sends and must not run without authorization. No scheduler/provider/remote migration is configured automatically.
- FAQ/About starter copy requires owner review. Contacts default unshared; secondary contacts confer no access. Reactivation remains separate from deletion; preserve conversations/photos on soft delete. Catalog expansion is reviewed reference data only, never competitor stock/assets or invented availability. Read OWNER_FEEDBACK.md and the additional SUPABASE_SETUP.md sections.

## Find and support

- Find follows My Facility (the /dashboard route) in the shared header; hover disclosure must also support keyboard/touch. Get Help is a footer link.
- Migration 012 adds user-private support tickets and support-screenshots Storage policies. Confirmed users can request help regardless of facility approval/membership. Actual account identity comes from Auth; editable contact/facility text never conveys privileges. Platform administrators may review support only, without any expansion of conversation access.
- Text tickets use ordinary publishable clients. Isolated SUPABASE_SUPPORT_SECRET_KEY certifies server-validated screenshots only. Never expose it or forward cookies. App/staff image rendering requires ready certification; retry deletion is confined by RLS to exact pending uploader paths. Use 60-second signed URLs without shared image optimization/cache.
- Default support-cleanup.mjs is local configuration-only; --execute connects/deletes and must not run without authorization. Only expired pending exact journal paths may be removed; ticket text and ready/fresh/other objects stay intact. No support emails or anonymous submissions are enabled.

## Profiles and headshots

- Migration 013 adds own-user profile_avatars and a caller-only transactional profile update RPC. Small sanitized 256px WebP headshots are stored inline (128 KiB max), not in a public bucket. No privileged key is used. Never allow SVG, arbitrary image URLs or identity/role edits through the profile form. Verified Auth email is read-only.
- Account business contact reads use my_active_facility_business_contact with live active membership and caller selection; never widen facility_contacts RLS or expose backup contacts to ordinary members.

## Featured listings and Marketplace landing

- The signed-out root login view includes an informational public listing preview below the form. Register/forgot/resend welcome variants retain their focused cards. /api/public-listing-preview must always use an isolated session-free publishable client and existing anonymous RLS, never cookies or secret credentials. Keep its query bounded/fixed, projection narrow and responses no-store. Renew 60-second photo URLs while visible; errors must not replace inventory with demo fixtures or disrupt login. Auto-scroll must pause for focus/hover/manual scrolling and respect reduced motion.

- Migration 014 adds RLS-protected boost requests and two featured slots. Approved live inventory managers may request only their own active stock; platform administrators alone review. All writes use guarded RPCs with transactional slot serialization, immutable listing/facility identity and stale revision checks. Never self-approve or add fees/payments.
- Public featured reads use the safe inventory projection with active/nondeleted/approved checks in one SQL snapshot. No private stock or fictional fallback. Connected root shows a standalone welcome/login page to signed-out visitors and redirects confirmed signed-in users to Marketplace; successful login still lands on Marketplace. Demo root still lands on Marketplace. Preserve password recovery and onboarding destinations. Filter popup drafts must not change results until Apply; keep applied URL state and reset pagination.

- Upload file limits and Server Action request limits live in src/lib/upload-limits.mjs: 3,000,000 bytes per file, 4,000,000 bytes per request, leaving headroom below Vercel's 4.5 MB ceiling. Keep all browser inputs (including screenshot retries), server checks and labels consistent. Existing 5 MiB Storage/SQL ceilings remain unchanged; the app is stricter.

## Authenticated phone photos and drafts

- Migration 015 adds draft inventory and guarded idempotent draft/photo submission operations. New create forms save private drafts first; publication uses the existing approved-manager/revision checks. No automatic draft purge.
- /listings/[id]/photos requires a confirmed eligible photo manager of the actual facility, independently of active selection. Its URL/QR is a locator, not a bearer permission. Only allowlisted exact UUID photo-page paths may follow login. No administrator override.
- Phone/photo inputs prepare supported still images locally (20 MB original / 20 MP max, 2000px output) and send <=3 MB. Server sanitization remains authoritative. Never import sharp or privileged clients into browser preparation.
- Poll only the private no-store photo API every 20 seconds while visible; preserve unsaved inventory fields. Photo actions do not revalidate the edit form. Preserve same-photo submission IDs on retry; never delete an in-flight upload on duplicate reservation errors.
- See the authenticated camera/phone section of SUPABASE_SETUP.md for migration order, retained-draft cleanup and real two-device tests.

- Operator recovery exception: scripts/recover-owner-password.mjs is an explicitly invoked, account/project-pinned, local-only Auth Admin tool using the existing server-only key. Default mode is configuration-only. Never invoke --execute for the user, collect passwords in chat, import it into app code, expose it as an API or broaden its targets. Tests must mock Auth; the user enters hidden passwords in their own terminal.

## Listing wizard and product approval

- Migration 016 introduces private incomplete listing_wizard_drafts, product_submissions, and guarded RPCs. Connected /listings/new is a four-step modal: existing product, facility details, existing photo/phone tools, review/publish. Classic editing of published inventory is unchanged.
- Save Draft may persist incomplete details separately from stock. Only validated details create a real private draft for photos; never invent quantities/prices. Resume setup and linked drafts from My Facility. Revisions prevent overwriting another editor; keep product/facility immutable once linked to stock. No automatic purge.
- Seller-proposed references remain pending until confirmed platform administrators approve at /admin/products. Approval resolves normalized manufacturer/catalog identity without overwriting shared records or creating stock. Migration 016 also closes legacy create-listing/create-draft product-creation bypasses. Trusted catalog imports remain operator-only.
- All new ordinary operations use publishable clients and live approved owner/editor permissions, including draft reads and direct RPCs. No platform administrator inventory override. Existing private photos, six-photo limits, sanitation, authenticated QR access and cleanup remain authoritative.
- Run npm test, npm run lint and npm run build; distinguish PGlite/mock-browser coverage from hosted PostgREST/Storage/device tests. Apply 016 only with explicit authorization; no new keys or bucket configuration.

## Facilitator Dashboard

- /admin and its four section URLs share an administrator-only layout and navigation tabs. Keep independent page/action/RPC checks; a persisted layout is never the only authorization boundary. Existing review forms and revalidation paths remain in place.
- Account and Find expose one Facilitator Dashboard link only for confirmed platform administrators. Facility ownership/administrator membership is insufficient. /api/facilitator-access returns only caller visibility using verified Auth plus the live database helper; private/no-store, Cookie variance, no privileged client or metadata-based roles. Hide links on unavailable/denied checks; never rely on hiding for security.

## Platform user administration

- Migration 020 adds a filtered, newest-first admin_user_directory_v2 projection and begin_account_bulk_item wrapper. Compact Users rows and batches of 1–20 accounts use the same per-account guarded audit/target/email/role checks, sequential Auth operations, service-only finalization and fail-closed removal/disable semantics. Never run real account mutations or reset email sends during implementation. Selection/review is explicit; do not automatically classify/delete spam accounts.
- Bulk excludes self/active platform administrators for every action, facility owners from removal, and unconfirmed/disabled targets from resets. The SQL guard independently rechecks live roles/status. 200 total administrative actions/hour per actor, with a 20/hour subset for invite/reset/email identity changes; preserve per-target reset cooldowns. A batch is not atomic across Auth; report each outcome, stop if authorization is lost, and never auto-replay failed/uncertain operations. New directory metadata is platform-only and grants no facility access.

- Migration 017 adds private account controls/audit and gated directory/operation RPCs. /admin/users is the fifth Facilitator tab. Ordinary signup/login/facilities still use publishable clients; createUserAdmin is a separate server-only, session-free use of existing SUPABASE_SECRET_KEY for this expressly privileged feature. Never broaden photo clients or pass caller cookies to the admin client.
- Every account mutation requires a confirmed, enabled live platform administrator, a reason, immutable expected account email, a stable request UUID and DB audit/rate-limit authorization. No arbitrary attribute spreading, known passwords, automatic email confirmation, role grants or facility joins. Own/other platform administrator status/email are protected; platform roles remain trusted operator SQL only.
- Disable commits a private live access gate before Auth ban; enable clears it only after successful unban. Restrictive table/Storage policies and patched existing app SECURITY DEFINER bodies gate old JWT requests. New public SECURITY DEFINER entry points must call private.require_enabled_account() or require_account_administrator(), including future migrations; persistent layouts or Auth bans alone are insufficient. Existing short signed URLs may survive until expiry.
- Auth/database work is not one transaction. Requested/uncertain journal entries block duplicates and require operator reconciliation. Never automatically resend or replay after network failure. Use service-only finish_account_admin_action only for an authorized journal claim. No password reveal. Migration 018 adds explicitly confirmed irreversible Auth soft removal of non-administrators who do not own facilities; never hard-delete Auth records or cascade shared business history. Removal commits a permanent access block before Auth, requires service-only claim reauthorization, and cannot be undone with Enable. Unresolved removals require trusted operator reconciliation.
- supabase/operator/grant-conner-admin.sql is the explicitly requested, idempotent operator grant for the existing confirmed Conner account. It was tested locally only; the remote read verified he is registered/confirmed/not banned but no private role write was performed. No direct SQL connection is configured; the operator must run that script in SQL Editor. Apply 017 before deploying this code.

## Scheduled email delivery

- .github/workflows/email-delivery.yml runs the existing bounded worker approximately every five minutes, main-only, serialized, opt-in via GitHub variable H2H_EMAIL_ENABLED=true. Secrets go only into the send step, not dependency installation. No pull-request trigger or public sending endpoint. GitHub schedules can be delayed/disabled for inactivity; monitor Actions and Resend.
- Migration 019 makes service-only claims check the queued user's live disabled/removed/Auth-banned status, in addition to watch/listing/facility/referral eligibility. Preserve receipts, stable provider idempotency, five attempts/23-hour expiry and 10-minute leases. Never automatically revive old/uncertain jobs under new IDs.
- scripts/email-runner.mjs is shared by the CLI/scheduler and tested with injected adapters. Default CLI remains local config-only. Never run --execute during implementation or send to real recipients without authorization. Ordinary account/marketplace clients retain publishable keys; worker-only key is SUPABASE_EMAIL_SECRET_KEY.

## Turnstile authentication

- NEXT_PUBLIC_TURNSTILE_SITE_KEY enables the shared managed widget for registration, password login, recovery and confirmation resend. Guard missing/oversized tokens server-side and forward captchaToken through ordinary Auth SDK options. Supabase performs authoritative validation; never consume a token separately with Siteverify, use privileged signup bypasses, or log tokens.
- Clear tokens on expiry/error and renew after each attempt. Preserve recovery/callback/refresh/logout/password update and authenticated photo-return destinations. Hosted CAPTCHA must be enabled with the matching secret only after widgets deploy. Never remove widgets while hosted CAPTCHA remains enabled; disable the hosted requirement first. No remote CAPTCHA settings or real email/account tests without authorization.

## November owner feedback

- Migration 021 adds multi-state/date inventory search, owner-provided manufacturer names, private signup declarations and required facility-specific NPI/authority/terms snapshots. Legacy ordinary onboarding RPCs are revoked; use onboard_facility_with_registration. Metadata is self-declared and never grants roles or approval. Preserve old records without inventing acceptance. NPI remains format-only and facilitator-reviewed. Placeholder terms/version must not be described as final lawyer-approved content.
- State filters are OR within the 50 states and AND with other filters. Short-date includes today through exactly 12 calendar months; missing dates match Any only. Preserve URL arrays through Search, Apply, Cancel and pagination. Manufacturer names alone never create products, stock or aliases.
- Reviewed facility approval transitions queue owner email; do not send on mere Auth confirmation or automatically email old approvals. New service-only claim_email_jobs_v2 supports this type; the old claim RPC skips it for worker rollout compatibility. Keep live recipient/facility/account checks and stable provider idempotency. Watchlists remain per-user opt-in emails. Apply 021 before code/worker publication; no live provider sends during implementation.

## Purchase offers and external shipping (025)

- Migration 026 adds the listing Buy This entry point: atomically create/reuse the facility conversation, then call send_purchase_offer. Reuse its structured chat event and unread notification; do not send a duplicate initial inquiry or independent alert. Preserve current eligibility, exact retries, stock checks and one-open-offer rule. Apply 026 before publishing this button.
- Offers are shared by eligible participant facilities in an existing listing conversation; notifications are ordinary immutable event messages, using existing personal read cursors and polling. No offer email/Realtime, separate double-counted notification queue, user-selected recipient or platform-admin conversation override. RLS and all RPCs independently check live enabled confirmed accounts, facility approval/membership and exact active facility for mutations.
- Buyers with conversation permission may request integer quantities at authoritative list price (expected listing revision) or custom USD unit price. Seller accept/deny/counter and shipping require an actual owner or inventory editor, not facility administrator alone. One open requested/countered/accepted offer per conversation. Seller counters once; buyer accept/decline closes that negotiation. Withdrawal is allowed only before acceptance. Pending Offers in My account and Notifications spans caller-eligible facilities, with buying/selling/history filters.
- Expected offer revisions and immutable per-actor request IDs/payload journals make retries exact and reject changed requests. All offers on stock lock the listing before offer rows; acceptance allocates quantity transactionally, decreases remaining active stock, or marks sold for full allocation (sold rows retain their last positive quantity). Prices/package units and live proposal-author eligibility are rechecked. Counter acceptance narrowly allocates the seller-authorized quote; it does not grant the buyer general inventory write permission. Event logging/rate-limit failure rolls back stock, offer and journal. No automatic restoring accepted stock; sellers reconcile manual cancellations/restocking using ordinary inventory permissions.
- Structured event records reference actual server-generated messages; ordinary text cannot forge events or action buttons. History/snapshots remain private to current eligible participants after sale. Current private inactive stock is not exposed by offer context. Shipping opens fixed FedEx/UPS URLs without addresses/credentials/tokens, new tab/noopener. Opening a link never buys a label or marks shipped. Seller explicitly confirms carrier and optional bounded plaintext tracking; H2H does not verify payment, labels, shipment or delivery. No paid shipping service or API is introduced.
- Apply migration 025 before publishing. No new secrets/settings. Run real PGlite/RLS/state/replay/competing-stock and action tests, browser checks without real forms/carrier purchases, lint and production build. Hosted two-facility exchanges and actual concurrency/load checks remain separate controlled tests. Exact allowlisted return destinations preserve conversation/offer view on facility switch without open redirects.

## Catalog review and listing moderation

- Migration 024 extends caller-owned watchlist criteria with inclusive USD min_price/max_price and negotiable=yes. All filters are AND; prices are asking price per listing quantity unit, not a final offer or per-item conversion. SKU selection fills manufacturer plus catalog number; keep manual exact input and private per-account ownership. No shared facility watchlists or retrospective match/email backfill. Recheck current price criteria in all email claim versions. Missing capability RPC hides price controls for safe rollout; server/SQL validation remains authoritative. Carrier API/Shippo integrations remain proposals only (OWNER_FEEDBACK.md); 025 authorizes only the external-carrier handoff, never label purchases by H2H.

- Migration 023 adds Product Review (/admin/catalog) and Current Marketplace Listings (/admin/listings). All page/action/RPC boundaries require live confirmed enabled platform administrators. Use ordinary authenticated guarded RPCs; no new privileged client, arbitrary product attributes or direct shared-table grants. Preserve normalized manufacturer/SKU identity, expected revisions, idempotent request IDs and private before/after audit evidence.
- Product Delete archives the reference for new selection, preserving existing inventory/history. DB guards block new stock/setup drafts and draft publication against deleted references; restoration is explicit. Product edits affect shared displays and require impact confirmation/reason. Never infer brand merges.
- Rejection is transactional: inactive stock, persistent republish hold, audit, own-facility dashboard notice and one eligible-recipient outbox job. Owner edits cannot clear the hold. Admin clearance never republishes. Preserve inactive listing RLS/photos/conversations and do not reveal private post-rejection stock in admin projections. Recipient identity comes from trusted author evidence or verified facility-owner fallback, never caller input.
- Worker claim v3 handles rejection mail; older claim versions skip it. Retain live account/email/membership/hold checks, per-job idempotency and bounded leases/retries. No actual provider/account/inventory mutations during implementation; apply 023 only with explicit remote authorization and deploy after migration.
