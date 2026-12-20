begin;
-- Reference-only catalog search: resolve the bounded result set before projecting
-- associated manufacturers. All catalog readers continue to use caller RLS.
create or replace function public.catalog_product_manufacturers(p_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'primary',x.is_primary) order by x.is_primary desc,x.name,x.id),'[]'::jsonb)
 from (
  select m.id,m.name,true as is_primary from public.products p join public.manufacturers m on m.id=p.manufacturer_id where p.id=p_id
  union all
  select m.id,m.name,false from public.product_manufacturer_links a join public.manufacturers m on m.id=a.manufacturer_id
  join public.products p on p.id=a.product_id where a.product_id=p_id and a.manufacturer_id<>p.manufacturer_id
 ) x;
$$;
create function public.catalog_product_search(p_query text default '',p_manufacturer uuid default null,p_kind text default '',p_category text default '') returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
 if p_query is null or length(p_query)>100 or p_kind is null or p_kind not in ('','capital','disposable','unclassified') or p_category is null or length(p_category)>100 then raise exception 'Choose valid catalog search filters.' using errcode='22023';end if;
 return (
 with candidates as materialized (
  select p.id,p.manufacturer_id,p.catalog_number,p.name,p.category,p.description,p.product_kind,m.name as manufacturer,
   (p.normalized_catalog_number=public.normalize_identity(p_query)) as exact_sku
  from public.products p join public.manufacturers m on m.id=p.manufacturer_id
  where p.archived_at is null
  and (p_manufacturer is null or p.manufacturer_id=p_manufacturer or exists(select 1 from public.product_manufacturer_links a where a.product_id=p.id and a.manufacturer_id=p_manufacturer))
  and (p_kind='' or coalesce(p.product_kind,'unclassified')=p_kind) and (p_category='' or p.category=p_category)
  and not exists(select 1 from regexp_split_to_table(lower(btrim(p_query)),'\s+') token where token<>''
   and strpos(lower(p.name||' '||p.catalog_number||' '||p.description||' '||m.name),token)=0
   and not exists(select 1 from public.product_manufacturer_links a join public.manufacturers am on am.id=a.manufacturer_id where a.product_id=p.id and strpos(lower(am.name),token)>0))
  order by exact_sku desc,p.name,p.id limit 50
 )
 select coalesce(jsonb_agg((to_jsonb(c)-'exact_sku')||jsonb_build_object('associated_manufacturers',public.catalog_product_manufacturers(c.id)) order by c.exact_sku desc,c.name,c.id),'[]'::jsonb) from candidates c);
end;$$;
revoke all on function public.catalog_product_search(text,uuid,text,text) from public;
grant execute on function public.catalog_product_search(text,uuid,text,text) to anon,authenticated;
create or replace function public.catalog_product_options(p_query text default '',p_manufacturer uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$select public.catalog_product_search(p_query,p_manufacturer,'','');$$;

-- Existing flat saved searches are preserved verbatim. New named watchlists hold
-- an OR of exact canonical products; each item's price constraints are ANDed.
alter table public.watchlists add column revision integer not null default 1;
create function private.validate_watchlist_criteria(p_criteria jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare c jsonb;k text;v text;items jsonb;seen uuid[]:='{}';pid uuid;
begin
 if p_criteria is null or jsonb_typeof(p_criteria)<>'object' or p_criteria='{}'::jsonb or length(p_criteria::text)>40000 then raise exception 'Choose watchlist products or filters.' using errcode='22023';end if;
 if p_criteria?'items' then
  if p_criteria-'items'<>'{}'::jsonb or jsonb_typeof(p_criteria->'items')<>'array' then raise exception 'Invalid watchlist products.' using errcode='22023';end if;
  items:=p_criteria->'items';
  if jsonb_array_length(items) not between 1 and 100 then raise exception 'Choose between 1 and 100 products per watchlist.' using errcode='22023';end if;
 else items:=jsonb_build_array(p_criteria);end if;
 for c in select value from jsonb_array_elements(items) loop
  if jsonb_typeof(c)<>'object' then raise exception 'Invalid watchlist item.' using errcode='22023';end if;
  for k,v in select key,value from jsonb_each_text(c) loop
   if jsonb_typeof(c->k)<>'string' or v is null or length(btrim(v)) not between 1 and 200
   or (p_criteria?'items' and k not in ('product_id','min_price','max_price','negotiable'))
   or (not p_criteria?'items' and k not in ('q','catalog_number','manufacturer','procedure_type','product_kind','min_price','max_price','negotiable')) then raise exception 'Invalid watchlist filter.' using errcode='22023';end if;
  end loop;
  if p_criteria?'items' then
   if coalesce(c->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Choose an approved catalog product.' using errcode='22023';end if;
   pid:=(c->>'product_id')::uuid;
   if pid=any(seen) or not exists(select 1 from public.products where id=pid) then raise exception 'Choose distinct approved catalog products.' using errcode='22023';end if;
   seen:=array_append(seen,pid);
  end if;
  if c?'product_kind' and c->>'product_kind' not in ('capital','disposable') then raise exception 'Invalid product kind.' using errcode='22023';end if;
  for k,v in select key,value from jsonb_each_text(c) where key in ('min_price','max_price') loop
   if v !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then raise exception 'Enter a valid USD price with at most two decimal places.' using errcode='22023';end if;
   if v::numeric>9999999999.99 then raise exception 'Price is too large.' using errcode='22023';end if;
  end loop;
  if c?'min_price' and c?'max_price' and (c->>'min_price')::numeric>(c->>'max_price')::numeric then raise exception 'Minimum price must not exceed maximum price.' using errcode='22023';end if;
  if c?'negotiable' and c->>'negotiable'<>'yes' then raise exception 'Choose negotiable listings only, or omit that filter.' using errcode='22023';end if;
 end loop;
end;$$;
revoke all on function private.validate_watchlist_criteria(jsonb) from public,anon,authenticated;
create or replace function private.validate_watchlist() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform private.require_enabled_account();
 if not exists(select 1 from auth.users where id=new.user_id and email_confirmed_at is not null) then raise exception 'Confirm your account before creating a watchlist.' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('watchlists:'||new.user_id::text,0));
 if tg_op='INSERT' and (select count(*) from public.watchlists where user_id=new.user_id)>=20 then raise exception 'Limit of 20 watchlists per account reached.' using errcode='22023';end if;
 perform private.validate_watchlist_criteria(new.criteria);
 if tg_op='INSERT' then new.revision:=1;else new.revision:=old.revision+1;end if;
 return new;
end;$$;
create function public.save_watchlist_group(p_id uuid,p_revision integer,p_name text,p_items jsonb,p_enabled boolean,p_email_enabled boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare w public.watchlists;body jsonb;
begin
 perform private.require_enabled_account();
 if auth.uid() is null or not exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) then raise exception 'Confirm your account before saving watchlists.' using errcode='42501';end if;
 if p_id is null or p_revision is null or p_revision<0 or p_enabled is null or p_email_enabled is null or p_name is null or length(btrim(p_name)) not between 2 and 120 then raise exception 'Enter a watchlist name of 2-120 characters.' using errcode='22023';end if;
 body:=jsonb_build_object('items',p_items);perform private.validate_watchlist_criteria(body);
 perform pg_advisory_xact_lock(hashtextextended('watchlists:'||auth.uid()::text,0));
 select * into w from public.watchlists where id=p_id for update;
 if found then
  if w.user_id<>auth.uid() then raise exception 'Watchlist unavailable.' using errcode='42501';end if;
  if w.name=btrim(p_name) and w.criteria=body and w.enabled=p_enabled and w.email_enabled=p_email_enabled then return to_jsonb(w);end if;
  if w.revision<>p_revision then raise exception 'This watchlist changed. Refresh before saving.' using errcode='22023';end if;
  update public.watchlists set name=btrim(p_name),criteria=body,enabled=p_enabled,email_enabled=p_email_enabled where id=p_id returning * into w;
 else
  if p_revision<>0 then raise exception 'Watchlist unavailable. Refresh before saving.' using errcode='22023';end if;
  insert into public.watchlists(id,user_id,name,criteria,enabled,email_enabled) values(p_id,auth.uid(),btrim(p_name),body,p_enabled,p_email_enabled) returning * into w;
 end if;
 return to_jsonb(w);
end;$$;
revoke all on function public.save_watchlist_group(uuid,integer,text,jsonb,boolean,boolean) from public,anon;
grant execute on function public.save_watchlist_group(uuid,integer,text,jsonb,boolean,boolean) to authenticated;
create function public.delete_watchlist_group(p_id uuid,p_revision integer) returns void
language plpgsql security definer set search_path='' as $$
declare w public.watchlists;
begin
 perform private.require_enabled_account();
 if auth.uid() is null then raise exception 'Sign in first.' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended('watchlists:'||auth.uid()::text,0));
 select * into w from public.watchlists where id=p_id for update;
 if not found or w.user_id<>auth.uid() then raise exception 'Watchlist unavailable.' using errcode='42501';end if;
 if w.revision is distinct from p_revision then raise exception 'This watchlist changed. Refresh before removing it.' using errcode='22023';end if;
 delete from public.watchlists where id=p_id;
end;$$;
revoke all on function public.delete_watchlist_group(uuid,integer) from public,anon;
grant execute on function public.delete_watchlist_group(uuid,integer) to authenticated;
create function private.watchlist_group_matches(p_criteria jsonb,p_product_id uuid,p_price numeric,p_negotiable boolean) returns boolean
language sql immutable set search_path='' as $$
 select case when p_criteria?'items' then exists(select 1 from jsonb_array_elements(p_criteria->'items') i where (i->>'product_id')::uuid=p_product_id and private.watchlist_price_matches(i,p_price,p_negotiable))
 else private.watchlist_price_matches(p_criteria,p_price,p_negotiable) end;
$$;
revoke all on function private.watchlist_group_matches(jsonb,uuid,numeric,boolean) from public,anon,authenticated;
-- Preserve the latest visibility, recipient, account, manufacturer and lease
-- checks verbatim. Every worker generation must recheck the current SKU items.
do $$declare definition text;rpc text;begin
 definition:=pg_get_functiondef('private.match_new_inventory()'::regprocedure);
 if strpos(definition,'private.watchlist_price_matches(w.criteria,new.price_usd,new.price_negotiable)')=0 then raise exception 'Unexpected inventory matcher definition.';end if;
 execute replace(definition,'private.watchlist_price_matches(w.criteria,new.price_usd,new.price_negotiable)','private.watchlist_group_matches(w.criteria,new.product_id,new.price_usd,new.price_negotiable)');
 foreach rpc in array array['claim_email_jobs','claim_email_jobs_v2','claim_email_jobs_v3'] loop
  definition:=pg_get_functiondef(('public.'||rpc||'(integer)')::regprocedure);
  if strpos(definition,'private.watchlist_price_matches(w.criteria,l.price_usd,l.price_negotiable)')=0 then raise exception 'Unexpected email claim definition: %',rpc;end if;
  execute replace(definition,'private.watchlist_price_matches(w.criteria,l.price_usd,l.price_negotiable)','private.watchlist_group_matches(w.criteria,l.product_id,l.price_usd,l.price_negotiable)');
 end loop;
end;$$;
notify pgrst,'reload schema';
commit;
