begin;
-- Expiration is checked at read/action time, not only at publication.
-- Undated inventory retains its explicit 'not provided' status; no expiry is fabricated.
create function private.inventory_date_visible_to(p_date date,p_user uuid,p_facility uuid default null) returns boolean
language sql stable security definer set search_path='' as $$
 select p_date is null or p_date>=current_date or exists(
 select 1 from public.profiles p join public.facilities f on f.id=coalesce(p_facility,p.active_facility_id)
 join public.facility_memberships m on m.facility_id=f.id and m.user_id=p.id join auth.users u on u.id=p.id
 where p.id=p_user and f.organization_type='training' and f.status='approved' and m.status='active'
 and (m.role<>'owner' or f.owner_user_id=p_user) and u.email_confirmed_at is not null
 and to_jsonb(u)->>'deleted_at' is null and coalesce((to_jsonb(u)->>'banned_until')::timestamptz,'-infinity')<=now()
 and not exists(select 1 from private.account_controls c where c.user_id=p_user and (c.disabled or c.removed_at is not null or c.removal_requested_at is not null)));
$$;
revoke all on function private.inventory_date_visible_to(date,uuid,uuid) from public,anon,authenticated;
create function public.marketplace_date_visible(p_date date) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin perform private.require_enabled_account();return private.inventory_date_visible_to(p_date,auth.uid());end;$$;
create function public.listing_date_visible(p_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin perform private.require_enabled_account();return exists(select 1 from public.listings l where l.id=p_id and public.marketplace_date_visible(l.expiration));end;$$;
revoke all on function public.marketplace_date_visible(date),public.listing_date_visible(uuid) from public;
grant execute on function public.marketplace_date_visible(date),public.listing_date_visible(uuid) to anon,authenticated;
create policy inventory_expiration_fence on public.listings as restrictive for select to anon,authenticated using(public.marketplace_date_visible(expiration) or public.inventory_can_view(facility_id));
create policy watchlist_expiration_fence on public.watchlist_matches as restrictive for select to authenticated using(public.listing_date_visible(listing_id));
create policy saved_expiration_fence on public.saved_listing_updates as restrictive for select to authenticated using(public.listing_date_visible(listing_id));
create or replace function public.photo_can_read(p_listing_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin perform private.require_enabled_account();return exists(select 1 from public.listings l where id=p_listing_id and status='active' and deleted_at is null and public.facility_is_public(facility_id) and public.marketplace_date_visible(expiration)) or public.photo_can_manage(p_listing_id);end;$$;
create or replace function public.conversation_access(p_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin perform private.require_enabled_account();return exists(select 1 from public.conversations c join public.listings l on l.id=c.listing_id where c.id=p_id
 and public.facility_is_public(c.buyer_facility_id) and public.facility_is_public(c.seller_facility_id)
 and (public.conversation_member(c.seller_facility_id) or (public.conversation_member(c.buyer_facility_id) and private.inventory_date_visible_to(l.expiration,auth.uid(),c.buyer_facility_id))));end;$$;
create function private.enforce_offer_organization_access() returns trigger
language plpgsql security definer set search_path='' as $$
declare buyer uuid;expiry date;
begin
 if tg_op='INSERT' or (new.status in ('requested','countered','accepted') and (new.status is distinct from old.status or new.unit_price is distinct from old.unit_price or new.quantity is distinct from old.quantity)) then
 select c.buyer_facility_id,l.expiration into buyer,expiry from public.conversations c join public.listings l on l.id=c.listing_id where c.id=new.conversation_id;
 if expiry<current_date and not exists(select 1 from public.facilities where id=buyer and organization_type='training' and status='approved') then raise exception 'Expired inventory is available only to approved training programs.' using errcode='42501';end if;
 end if;return new;
end;$$;
revoke all on function private.enforce_offer_organization_access() from public,anon,authenticated;
create trigger enforce_offer_organization_access before insert or update on public.purchase_offers for each row execute function private.enforce_offer_organization_access();
-- Patch the actual installed bodies to retain the account gates and signatures
-- introduced by earlier migrations. Every patch requires its expected source.
do $patch$
declare f record;body text;needle text;replacement text;
begin
 for f in select p.oid,p.proname,p.prosrc,pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any(array['search_inventory','search_inventory_v2','search_inventory_v3','public_featured_inventory','public_featured_listing_ids','listing_business_contact','contact_listing_seller','claim_email_jobs','claim_email_jobs_v2','claim_email_jobs_v3','my_saved_listing_updates','my_saved_listing_update_count']) loop
 body:=f.prosrc;
 if f.proname in ('search_inventory','search_inventory_v2','search_inventory_v3') then
 needle:='where v.deleted_at is null';replacement:='where (p_facility_id is not null or public.marketplace_date_visible(v.expiration)) and v.deleted_at is null';
 elsif f.proname='public_featured_inventory' then needle:='and v.status=';replacement:='and public.marketplace_date_visible(v.expiration) and v.status=';
 elsif f.proname='public_featured_listing_ids' then needle:='and l.status=';replacement:='and public.marketplace_date_visible(l.expiration) and l.status=';
 elsif f.proname='listing_business_contact' then needle:='and c.share_business_contact';replacement:='and private.inventory_date_visible_to(l.expiration,auth.uid(),p_buyer_facility_id) and c.share_business_contact';
 elsif f.proname='contact_listing_seller' then needle:='if l.id is null';replacement:='if not private.inventory_date_visible_to(l.expiration,auth.uid(),p_buyer_facility_id) then raise exception ''This listing is unavailable to this organization.'' using errcode=''42501'';end if; if l.id is null';
 elsif f.proname like 'claim_email_jobs%' then needle:='where w.id=job.watchlist_id';replacement:='where private.inventory_date_visible_to(l.expiration,job.user_id) and w.id=job.watchlist_id';
 elsif f.proname='my_saved_listing_updates' then
 body:=replace(body,'where n.user_id=auth.uid()','where public.listing_date_visible(n.listing_id) and n.user_id=auth.uid()');
 needle:='where user_id=auth.uid()';replacement:='where public.listing_date_visible(listing_id) and user_id=auth.uid()';
 else needle:='where user_id=auth.uid()';replacement:='where public.listing_date_visible(listing_id) and user_id=auth.uid()';
 end if;
 if strpos(body,needle)=0 then raise exception 'Expected inventory access patch missing: %',f.proname;end if;
 body:=replace(body,needle,replacement);
 execute replace(f.definition,f.prosrc,body);
 end loop;
 -- Background matching is user-private, using that user's current selected org.
 select p.oid,p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='match_new_inventory';
 if f.oid is null then raise exception 'Watchlist trigger missing';end if;
 body:=replace(f.prosrc,'destination:=null;','if not private.inventory_date_visible_to(new.expiration,w.user_id) then continue;end if;destination:=null;');
 if body=f.prosrc then raise exception 'Watchlist source changed';end if;
 execute replace(f.definition,f.prosrc,body);
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='offer_member_live';
 body:=replace(f.prosrc,'and m.facility_id=p_facility','and (not p_inventory or f.organization_type=''healthcare'') and m.facility_id=p_facility');
 if body=f.prosrc then raise exception 'Offer membership source changed';end if;
 execute replace(f.definition,f.prosrc,body);
end;
$patch$;
commit;
