begin;
-- Listing-page entry point. Reuse the offer engine and its chat-event notifications;
-- creating a conversation and sending the offer succeed or roll back together.
create function public.request_listing_purchase(p_request_id uuid,p_listing_id uuid,p_facility_id uuid,p_listing_revision integer,p_quantity integer,p_price_mode text,p_unit_price numeric default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare l public.listings;cid uuid;oid uuid;
begin
 perform private.require_offer_facility(p_facility_id);
 -- Match the existing offer engine's sender/listing lock order.
 perform pg_advisory_xact_lock(hashtextextended('h2h-offer-user:'||auth.uid()::text,0));
 select * into l from public.listings where id=p_listing_id for update;
 if l.id is null or l.facility_id=p_facility_id then raise exception 'Choose a listing from another facility.' using errcode='22023';end if;
 perform private.require_offer_facility(p_facility_id);
 select id into cid from public.conversations where listing_id=l.id and buyer_facility_id=p_facility_id;
 if cid is null then
  if l.status<>'active' or l.deleted_at is not null or l.moderation_rejected or not public.facility_is_public(l.facility_id) then
   raise exception 'Purchase requests require active inventory from an approved seller.' using errcode='22023';end if;
  insert into public.conversations(listing_id,buyer_facility_id,seller_facility_id)
   values(l.id,p_facility_id,l.facility_id) on conflict(listing_id,buyer_facility_id) do nothing;
  select id into cid from public.conversations where listing_id=l.id and buyer_facility_id=p_facility_id;
 end if;
 oid:=public.send_purchase_offer(p_request_id,cid,p_facility_id,p_listing_revision,p_quantity,p_price_mode,p_unit_price);
 return jsonb_build_object('offer_id',oid,'conversation_id',cid);
end;$$;
revoke all on function public.request_listing_purchase(uuid,uuid,uuid,integer,integer,text,numeric) from public,anon;
grant execute on function public.request_listing_purchase(uuid,uuid,uuid,integer,integer,text,numeric) to authenticated;
commit;
