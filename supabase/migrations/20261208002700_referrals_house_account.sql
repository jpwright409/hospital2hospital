begin;
-- A narrowly scoped testing exception; this never grants membership or approval.
create function private.unlimited_test_inventory(p_facility_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.facilities where id=p_facility_id
 and owner_user_id='bab83af2-1fb8-4117-9572-4ba067ce9000'::uuid and lower(btrim(name))='house account');
$$;
revoke all on function private.unlimited_test_inventory(uuid) from public,anon,authenticated;
create or replace function public.submit_product_reference(p_id uuid,p_facility_id uuid,p_product jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare r public.product_submissions;body jsonb;
begin
 perform private.require_inventory_manager(p_facility_id);
 if p_id is null or p_product is null or jsonb_typeof(p_product)<>'object' then raise exception 'Enter product information.' using errcode='22023'; end if;
 body:=jsonb_build_object('manufacturer',btrim(p_product->>'manufacturer'),'catalog_number',btrim(p_product->>'catalog_number'),
  'name',btrim(p_product->>'name'),'category',btrim(p_product->>'category'),'description',coalesce(p_product->>'description',''),'product_kind',p_product->>'product_kind');
 if length(coalesce(body->>'manufacturer','')) not between 2 and 120 or length(coalesce(body->>'catalog_number','')) not between 1 and 100
  or length(coalesce(body->>'name','')) not between 2 and 180 or length(coalesce(body->>'category','')) not between 2 and 100
  or length(body->>'description')>4000 or coalesce(body->>'product_kind','') not in ('capital','disposable') then raise exception 'Complete the manufacturer, catalog/SKU, name, category and product type within the displayed limits.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('product-submit:'||p_id::text,0));
 select * into r from public.product_submissions where id=p_id;
 if found then
  if r.facility_id<>p_facility_id or r.requested_by<>auth.uid() or body<>jsonb_build_object('manufacturer',r.manufacturer,'catalog_number',r.catalog_number,'name',r.name,'category',r.category,'description',r.description,'product_kind',r.product_kind) then raise exception 'Submission changed. Reload before submitting again.' using errcode='42501'; end if;
  return r.id;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('product-facility:'||p_facility_id::text,0));
 select * into r from public.product_submissions where facility_id=p_facility_id and status='pending'
  and normalized_manufacturer=public.normalize_identity(body->>'manufacturer') and normalized_catalog_number=public.normalize_identity(body->>'catalog_number');
 if found then return r.id; end if;
 if not private.unlimited_test_inventory(p_facility_id) and (select count(*) from public.product_submissions where facility_id=p_facility_id and created_at>clock_timestamp()-interval '1 day')>=20 then raise exception 'Product submission limit reached. Try again tomorrow.' using errcode='22023'; end if;
 insert into public.product_submissions(id,facility_id,requested_by,manufacturer,catalog_number,name,category,description,product_kind)
 values(p_id,p_facility_id,auth.uid(),body->>'manufacturer',body->>'catalog_number',body->>'name',body->>'category',body->>'description',body->>'product_kind');
 return p_id;
end;$$;
create or replace function public.save_listing_wizard(p_id uuid,p_facility_id uuid,p_product_id uuid,p_revision integer,p_data jsonb,p_step integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d public.listing_wizard_drafts;k text;v jsonb;
begin
 perform private.require_inventory_manager(p_facility_id);
 if p_id is null or p_step is null or p_step not between 2 and 4 or p_data is null or jsonb_typeof(p_data)<>'object' or length(p_data::text)>20000 then raise exception 'Invalid draft details.' using errcode='22023'; end if;
 for k,v in select key,value from jsonb_each(p_data) loop
  if k not in ('quantity','quantity_unit','units_per_package','price_usd','inventory_kind','price_negotiable','procedure_type','condition','expiration','sterile','single_use','packaging','notes')
    or jsonb_typeof(v)<>'string' or length(v#>>'{}')>2000 then raise exception 'Invalid draft field.' using errcode='22023'; end if;
 end loop;
 if not exists(select 1 from public.products where id=p_product_id) then raise exception 'Choose an approved catalog product.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('wizard:'||p_id::text,0));
 select * into d from public.listing_wizard_drafts where id=p_id for update;
 if found then
  if d.facility_id<>p_facility_id then raise exception 'Draft unavailable.' using errcode='42501'; end if;
  if d.revision is distinct from p_revision or d.published_at is not null then raise exception 'Draft changed. Reload before saving.' using errcode='22023'; end if;
  if d.listing_id is not null and (d.product_id<>p_product_id or not exists(select 1 from public.listings where id=d.listing_id and status='draft' and deleted_at is null)) then raise exception 'This listing identity or status changed. Open its listing editor.' using errcode='22023'; end if;
  if p_step>2 and d.listing_id is null then raise exception 'Complete product details before adding photos.' using errcode='22023'; end if;
  update public.listing_wizard_drafts set product_id=p_product_id,data=p_data,step=p_step,revision=revision+1,updated_at=clock_timestamp() where id=p_id returning * into d;
 else
  if p_revision is distinct from 0 or p_step<>2 then raise exception 'Start with product selection and details.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('wizard-facility:'||p_facility_id::text,0));
  if not private.unlimited_test_inventory(p_facility_id) and (select count(*) from public.listing_wizard_drafts where facility_id=p_facility_id and listing_id is null and published_at is null)>=100 then raise exception 'Finish or remove existing setup drafts before adding more (100 per facility).' using errcode='22023'; end if;
  insert into public.listing_wizard_drafts(id,facility_id,created_by,product_id,data) values(p_id,p_facility_id,auth.uid(),p_product_id,p_data) returning * into d;
 end if;
 return to_jsonb(d);
end;$$;
alter table public.facility_referrals add column first_name text not null default '' check(length(first_name)<=120),add column last_name text not null default '' check(length(last_name)<=120);
create function public.refer_facility_v2(p_id uuid,p_facility_id uuid,p_email text,p_first_name text,p_last_name text) returns uuid
language plpgsql security definer set search_path='' as $$
declare result public.facility_referrals;referrer text;facility text;
begin
 perform private.require_conversation_member(p_facility_id);
 p_email:=lower(btrim(p_email));p_first_name:=btrim(coalesce(p_first_name,''));p_last_name:=btrim(coalesce(p_last_name,''));
 if length(p_first_name) not between 1 and 120 or length(p_last_name) not between 1 and 120 or (p_first_name||p_last_name) ~ '[[:cntrl:]]' then raise exception 'Enter a first and last name of 1-120 characters.' using errcode='22023';end if;
 if p_id is null or p_email is null or length(p_email)>254 or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Enter a valid recipient email.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('referrals:'||auth.uid()::text,0));
 perform pg_advisory_xact_lock(hashtextextended('referral-address:'||p_email,0));
 select * into result from public.facility_referrals where id=p_id;
 if result.id is not null then
  if result.user_id<>auth.uid() or result.facility_id<>p_facility_id or result.recipient_email<>p_email or result.first_name<>p_first_name or result.last_name<>p_last_name then raise exception 'This submission is unavailable or changed.' using errcode='42501'; end if;
  return result.id;
 end if;
 if (select count(*) from public.facility_referrals where user_id=auth.uid() and created_at>clock_timestamp()-interval '1 day')>=10
 or exists(select 1 from public.facility_referrals where recipient_email=p_email and created_at>clock_timestamp()-interval '7 days') then raise exception 'Referral limit reached, or this address was invited recently. Try later.' using errcode='22023'; end if;
 select display_name into referrer from public.profiles where id=auth.uid();select name into facility from public.facilities where id=p_facility_id;
 insert into public.facility_referrals(id,user_id,facility_id,recipient_email,first_name,last_name) values(p_id,auth.uid(),p_facility_id,p_email,p_first_name,p_last_name);
 insert into private.email_jobs(kind,user_id,recipient,referral_id,payload) values('referral',auth.uid(),p_email,p_id,jsonb_build_object('referrer',referrer,'facility',facility,'first_name',p_first_name,'last_name',p_last_name));
 return p_id;
end;$$;
revoke all on function public.refer_facility_v2(uuid,uuid,text,text,text) from public,anon;
grant execute on function public.refer_facility_v2(uuid,uuid,text,text,text) to authenticated;
commit;
