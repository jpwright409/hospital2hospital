begin;
-- Primary manufacturer + SKU remains the canonical identity. Additional names
-- are reviewed product associations, not inferred global company relationships.
create table public.product_manufacturer_links (
 product_id uuid not null references public.products,manufacturer_id uuid not null references public.manufacturers,
 created_at timestamptz not null default clock_timestamp(),primary key(product_id,manufacturer_id)
);
alter table public.product_manufacturer_links enable row level security;
revoke all on public.product_manufacturer_links from public,anon,authenticated;
grant select on public.product_manufacturer_links to anon,authenticated;
create policy product_manufacturer_links_read on public.product_manufacturer_links for select to anon,authenticated using(true);
create policy product_manufacturer_links_enabled on public.product_manufacturer_links as restrictive for all to authenticated using(public.account_access_enabled()) with check(public.account_access_enabled());
alter table public.product_submissions add column additional_manufacturer_names text[] not null default '{}'::text[] check(cardinality(additional_manufacturer_names)<=20);
create function private.validated_product_manufacturers(p_value jsonb) returns text[]
language plpgsql stable set search_path='' as $$
declare result text[];
begin
 if p_value is null then return '{}'::text[];end if;
 if jsonb_typeof(p_value)<>'array' then raise exception 'Choose valid additional manufacturers.' using errcode='22023';end if;
 if jsonb_array_length(p_value)>20 or exists(select 1 from jsonb_array_elements(p_value) x where jsonb_typeof(x)<>'string' or length(btrim(x#>>'{}')) not between 2 and 120 or (x#>>'{}') ~ '[[:cntrl:]]') then raise exception 'Choose up to 20 manufacturer names of 2-120 characters.' using errcode='22023';end if;
 select coalesce(array_agg(name order by normalized),'{}'::text[]) into result from (select distinct on(public.normalize_identity(value)) btrim(value) as name,public.normalize_identity(value) as normalized from jsonb_array_elements_text(p_value) order by public.normalize_identity(value),value) items;
 return result;
end;$$;
create function private.resolve_product_manufacturers(p_names text[]) returns uuid[]
language plpgsql set search_path='' as $$
declare item text;mid uuid;result uuid[]:='{}'::uuid[];
begin
 foreach item in array p_names loop
  insert into public.manufacturers(name) values(item) on conflict(normalized_name) do nothing;
  select id into mid from public.manufacturers where normalized_name=public.normalize_identity(item);result:=array_append(result,mid);
 end loop;return result;
end;$$;
revoke all on function private.resolve_product_manufacturers(text[]) from public,anon,authenticated;
create function private.product_additional_manufacturer_ids(p_id uuid) returns uuid[]
language sql stable set search_path='' as $$select coalesce(array_agg(manufacturer_id order by manufacturer_id),'{}'::uuid[]) from public.product_manufacturer_links where product_id=p_id;$$;
create function private.product_manufacturer_selections(p_ids uuid[]) returns jsonb
language sql stable set search_path='' as $$select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id),'[]'::jsonb) from public.manufacturers where id=any(p_ids);$$;
revoke all on function private.validated_product_manufacturers(jsonb),private.product_additional_manufacturer_ids(uuid),private.product_manufacturer_selections(uuid[]) from public,anon,authenticated;
create function public.catalog_product_manufacturers(p_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'primary',m.id=p.manufacturer_id) order by (m.id=p.manufacturer_id) desc,m.name,m.id),'[]'::jsonb)
 from public.products p join public.manufacturers m on m.id=p.manufacturer_id or exists(select 1 from public.product_manufacturer_links a where a.product_id=p.id and a.manufacturer_id=m.id) where p.id=p_id;
$$;
create function public.catalog_manufacturer_names(p_id uuid) returns text
language sql stable security invoker set search_path='' as $$select coalesce(string_agg(x->>'name',' / '),'') from jsonb_array_elements(public.catalog_product_manufacturers(p_id)) x;$$;
revoke all on function public.catalog_product_manufacturers(uuid),public.catalog_manufacturer_names(uuid) from public;
grant execute on function public.catalog_product_manufacturers(uuid),public.catalog_manufacturer_names(uuid) to anon,authenticated;
-- Retain the installed function OIDs, account gates, audit and retry semantics.
do $patch$
declare f record;body text;definition text;
begin
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='submit_product_reference';
 body:=replace(f.prosrc,'declare r public.product_submissions;body jsonb;','declare r public.product_submissions;body jsonb;names text[];');
 body:=replace(body,'perform private.require_inventory_manager(p_facility_id);','perform private.require_inventory_manager(p_facility_id); names:=private.validated_product_manufacturers(p_product->''additional_manufacturer_names'');');
 body:=replace(body,'if r.archived_at is not null or r.facility_id','if r.additional_manufacturer_names is distinct from names or r.archived_at is not null or r.facility_id');
 body:=replace(body,'if found then return r.id; end if;','if found then if r.additional_manufacturer_names is distinct from names then raise exception ''A pending request already exists with different manufacturers. Ask a facilitator to review it.'' using errcode=''22023'';end if;return r.id;end if;');
 body:=replace(body,'product_kind,duplicate_acknowledged)','product_kind,duplicate_acknowledged,additional_manufacturer_names)');
 body:=replace(body,'coalesce(p_product->''duplicate_acknowledged''=''true''::jsonb,false));','coalesce(p_product->''duplicate_acknowledged''=''true''::jsonb,false),names);');
 if body=f.prosrc or strpos(body,',names);')=0 then raise exception 'Submission source changed';end if;execute replace(f.definition,f.prosrc,body);
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='edit_product_submission';
 body:=replace(f.prosrc,'declare r public.product_submissions;body jsonb;','declare r public.product_submissions;body jsonb;names text[];');
 body:=replace(body,'body:=jsonb_build_object','names:=case when p_product ? ''additional_manufacturer_names'' then private.validated_product_manufacturers(p_product->''additional_manufacturer_names'') else r.additional_manufacturer_names end; body:=jsonb_build_object');
 body:=replace(body,'set manufacturer=body','set additional_manufacturer_names=names,manufacturer=body');
 if body=f.prosrc or strpos(body,'additional_manufacturer_names=names')=0 then raise exception 'Submission edit source changed';end if;execute replace(f.definition,f.prosrc,body);
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='review_product_reference';
 body:=replace(f.prosrc,'on conflict(manufacturer_id,normalized_catalog_number) do nothing;','on conflict(manufacturer_id,normalized_catalog_number) do nothing returning id into pid; if pid is not null then insert into public.product_manufacturer_links(product_id,manufacturer_id) select pid,x from unnest(private.resolve_product_manufacturers(r.additional_manufacturer_names)) x where x<>mid on conflict do nothing;end if;');
 if body=f.prosrc then raise exception 'Submission approval source changed';end if;execute replace(f.definition,f.prosrc,body);
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='product_submission_review_queue';
 body:=replace(f.prosrc,'select s.*,f.name as facility_name,','select s.*,to_jsonb(s.additional_manufacturer_names) as additional_manufacturers,f.name as facility_name,');
 if body=f.prosrc then raise exception 'Submission queue source changed';end if;execute replace(f.definition,f.prosrc,body);
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='admin_manage_catalog_product';
 body:=replace(f.prosrc,'body jsonb;mid uuid;','body jsonb;mid uuid;mids uuid[];');
 body:=replace(body,'to_jsonb(item)','(to_jsonb(item)||jsonb_build_object(''additional_manufacturer_ids'',private.product_additional_manufacturer_ids(item.id)))');
 body:=replace(body,'if p_action=''update'' then','if p_action=''update'' then mids:=case when p_product ? ''additional_manufacturer_names'' then private.resolve_product_manufacturers(private.validated_product_manufacturers(p_product->''additional_manufacturer_names'')) else private.product_additional_manufacturer_ids(item.id) end;');
 body:=replace(body,'elsif p_action=''archive'' then','delete from public.product_manufacturer_links where product_id=p_id; insert into public.product_manufacturer_links(product_id,manufacturer_id) select p_id,x from unnest(mids) x where x<>item.manufacturer_id on conflict do nothing; elsif p_action=''archive'' then');
 if body=f.prosrc or strpos(body,'unnest(mids)')=0 then raise exception 'Catalog edit source changed';end if;execute replace(f.definition,f.prosrc,body);
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='admin_catalog_directory';
 body:=replace(f.prosrc,'select p.*,m.name as manufacturer,','select p.*,public.catalog_product_manufacturers(p.id) as associated_manufacturers,private.product_additional_manufacturer_ids(p.id) as additional_manufacturer_ids,m.name as manufacturer,');
 body:=replace(body,'m.name||'' ''||p.category','public.catalog_manufacturer_names(p.id)||'' ''||p.category');
 if body=f.prosrc then raise exception 'Catalog directory source changed';end if;execute replace(f.definition,f.prosrc,body);
 -- Append public reference metadata while preserving the safe inventory projection.
 definition:=regexp_replace(pg_get_viewdef('public.marketplace_inventory'::regclass,true),';[[:space:]]*$','');
 execute 'create or replace view public.marketplace_inventory with (security_invoker=true) as select v.*,public.catalog_product_manufacturers(v.product_id) as associated_manufacturers from ('||definition||') v';
 for f in select p.prosrc,pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('search_inventory','search_inventory_v2','search_inventory_v3') loop
 body:=replace(f.prosrc,'v.manufacturer_id::text=p_manufacturer','(v.manufacturer_id::text=p_manufacturer or exists(select 1 from public.product_manufacturer_links a where a.product_id=v.product_id and a.manufacturer_id::text=p_manufacturer))');
 body:=replace(body,'v.name||'' ''||v.manufacturer||'' ''||v.catalog_number','v.name||'' ''||public.catalog_manufacturer_names(v.product_id)||'' ''||v.catalog_number');
 if body=f.prosrc then raise exception 'Inventory search source changed';end if;execute replace(f.definition,f.prosrc,body);
 end loop;
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='match_new_inventory';
 body:=replace(f.prosrc,'public.normalize_identity(w.criteria->>''manufacturer'')<>public.normalize_identity(m.name)','not exists(select 1 from jsonb_array_elements(public.catalog_product_manufacturers(p.id)) x where public.normalize_identity(x->>''name'')=public.normalize_identity(w.criteria->>''manufacturer''))');
 body:=replace(body,'p.name||'' ''||p.catalog_number||'' ''||m.name||'' ''||p.description','p.name||'' ''||p.catalog_number||'' ''||public.catalog_manufacturer_names(p.id)||'' ''||p.description');
 if body=f.prosrc then raise exception 'Watchlist manufacturer source changed';end if;execute replace(f.definition,f.prosrc,body);
 for f in select p.prosrc,pg_get_functiondef(p.oid) as definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('claim_email_jobs','claim_email_jobs_v2','claim_email_jobs_v3') loop
 body:=replace(f.prosrc,'and w.id=job.watchlist_id','and (not (w.criteria ? ''manufacturer'') or exists(select 1 from jsonb_array_elements(public.catalog_product_manufacturers(l.product_id)) x where public.normalize_identity(x->>''name'')=public.normalize_identity(w.criteria->>''manufacturer''))) and w.id=job.watchlist_id');
 if body=f.prosrc then raise exception 'Watchlist email manufacturer source changed';end if;execute replace(f.definition,f.prosrc,body);
 end loop;
end;$patch$;
create function public.catalog_product_options(p_query text default '',p_manufacturer uuid default null) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
 if p_query is null or length(p_query)>100 then raise exception 'Enter up to 100 search characters.' using errcode='22023';end if;
 return (select coalesce(jsonb_agg(to_jsonb(items) order by name,id),'[]'::jsonb) from (
 select p.id,p.manufacturer_id,p.catalog_number,p.name,p.category,p.description,p.product_kind,m.name as manufacturer,public.catalog_product_manufacturers(p.id) as associated_manufacturers
 from public.products p join public.manufacturers m on m.id=p.manufacturer_id where p.archived_at is null
 and (p_manufacturer is null or p.manufacturer_id=p_manufacturer or exists(select 1 from public.product_manufacturer_links a where a.product_id=p.id and a.manufacturer_id=p_manufacturer))
 and not exists(select 1 from regexp_split_to_table(lower(btrim(p_query)),'\s+') token where token<>'' and strpos(lower(p.name||' '||p.catalog_number||' '||public.catalog_manufacturer_names(p.id)),token)=0)
 order by p.name,p.id limit 50) items);
end;$$;
revoke all on function public.catalog_product_options(text,uuid) from public;
grant execute on function public.catalog_product_options(text,uuid) to anon,authenticated;
create function public.admin_catalog_export(p_after uuid default null,p_limit integer default 250) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.require_account_administrator();
 if p_limit is null or p_limit not between 1 and 250 then raise exception 'Invalid export batch size.' using errcode='22023';end if;
 return (select coalesce(jsonb_agg(to_jsonb(items) order by id),'[]'::jsonb) from (
 select p.id,p.catalog_number,p.name,p.description,p.category,p.product_kind,p.gtin,m.name as manufacturer,
 public.catalog_product_manufacturers(p.id) as associated_manufacturers,p.reference_source,p.revision,p.created_at,p.updated_at,p.archived_at
 from public.products p join public.manufacturers m on m.id=p.manufacturer_id where p_after is null or p.id>p_after order by p.id limit p_limit) items);
end;$$;
revoke all on function public.admin_catalog_export(uuid,integer) from public,anon;
grant execute on function public.admin_catalog_export(uuid,integer) to authenticated;
commit;
