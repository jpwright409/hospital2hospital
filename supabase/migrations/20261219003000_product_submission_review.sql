begin;
create function private.registration_certification(p_version text) returns text language plpgsql immutable set search_path='' as $$
begin
 if p_version='authority-2026-12-19' then return 'I certify that I am an employee, officer, or authorized representative of the organization named above; that I have authority to register this account and conduct the activities permitted for this organization’s approved account type (which can include listing, selling, and purchasing inventory); that the information I have provided is true and complete; and that I agree to the Hospital2Hospital Terms and Conditions on behalf of the organization.';end if;
 if p_version='authority-2026-11-04' then return 'I certify that I am an authorized employee/officer of this facility with authority to register this account.';end if;
 raise exception 'Unknown registration certification version.' using errcode='22023';
end;$$;
revoke all on function private.registration_certification(text) from public,anon,authenticated;
alter table private.organization_consents add column certification_version text not null default 'authority-2026-11-04';
alter table private.signup_consents add column certification_version text not null default 'authority-2026-11-04';
do $patch$
declare f record;body text;
begin
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='onboard_organization';
 body:=replace(f.prosrc,'terms_content,certification)','terms_content,certification,certification_version)');
 body:=replace(body,'''I certify that I am an authorized employee/officer of this facility with authority to register this account.'' from auth.users','private.registration_certification(coalesce(p_registration->>''certification_version'',''authority-2026-11-04'')),coalesce(p_registration->>''certification_version'',''authority-2026-11-04'') from auth.users');
 if body=f.prosrc or strpos(body,'private.registration_certification')=0 then raise exception 'Application consent source changed';end if;
 execute replace(f.definition,f.prosrc,body);
 select p.prosrc,pg_get_functiondef(p.oid) as definition into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname='capture_signup_consent';
 body:=replace(f.prosrc,'terms_content,certification)','terms_content,certification,certification_version)');
 body:=replace(body,'''I certify that I am an authorized employee/officer of this facility with authority to register this account.'');','private.registration_certification(coalesce(new.raw_user_meta_data->>''certification_version'',''authority-2026-11-04'')),coalesce(new.raw_user_meta_data->>''certification_version'',''authority-2026-11-04''));');
 if body=f.prosrc or strpos(body,'private.registration_certification')=0 then raise exception 'Signup consent source changed';end if;
 execute replace(f.definition,f.prosrc,body);
end;$patch$;
alter table public.product_submissions drop constraint product_submissions_category_check;
alter table public.product_submissions add constraint product_submissions_category_check check(length(btrim(category))=0 or length(btrim(category)) between 2 and 100),add column duplicate_acknowledged boolean not null default false,add column archived_at timestamptz;
create table private.product_submission_audit (
 id uuid primary key default gen_random_uuid(),submission_id uuid not null references public.product_submissions,
 actor_id uuid references auth.users,action text not null,before_data jsonb not null,after_data jsonb not null,created_at timestamptz not null default clock_timestamp()
);
alter table private.product_submission_audit enable row level security;
revoke all on private.product_submission_audit from public,anon,authenticated;
create function private.audit_product_submission() returns trigger language plpgsql security definer set search_path='' as $$
begin insert into private.product_submission_audit(submission_id,actor_id,action,before_data,after_data) values(new.id,auth.uid(),case when new.archived_at is distinct from old.archived_at then 'archive' when new.status is distinct from old.status then new.status else 'edit' end,to_jsonb(old),to_jsonb(new));return new;end;$$;
revoke all on function private.audit_product_submission() from public,anon,authenticated;
create trigger audit_product_submission after update on public.product_submissions for each row execute function private.audit_product_submission();
create function public.product_submission_duplicates(p_facility_id uuid,p_manufacturer text,p_catalog text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.require_inventory_manager(p_facility_id);
 if length(coalesce(p_manufacturer,''))>120 or length(coalesce(p_catalog,''))>100 then raise exception 'Enter a valid manufacturer and SKU.' using errcode='22023';end if;
 return (select coalesce(jsonb_agg(to_jsonb(items)),'[]'::jsonb) from (select p.id,p.name,p.catalog_number,m.name as manufacturer from public.products p join public.manufacturers m on m.id=p.manufacturer_id where p.archived_at is null and m.normalized_name=public.normalize_identity(p_manufacturer) and p.normalized_catalog_number=public.normalize_identity(p_catalog) order by p.id limit 10) items);
end;$$;
revoke all on function public.product_submission_duplicates(uuid,text,text) from public,anon;
grant execute on function public.product_submission_duplicates(uuid,text,text) to authenticated;
create or replace function public.submit_product_reference(p_id uuid,p_facility_id uuid,p_product jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare r public.product_submissions;body jsonb;
begin
 perform private.require_enabled_account();
 perform private.require_inventory_manager(p_facility_id);
 if p_id is null or p_product is null or jsonb_typeof(p_product)<>'object' then raise exception 'Enter product information.' using errcode='22023'; end if;
 body:=jsonb_build_object('manufacturer',btrim(p_product->>'manufacturer'),'catalog_number',btrim(p_product->>'catalog_number'),
  'name',btrim(p_product->>'name'),'category',btrim(coalesce(p_product->>'category','')),'description',coalesce(p_product->>'description',''),'product_kind',p_product->>'product_kind');
 if length(coalesce(body->>'manufacturer','')) not between 2 and 120 or length(coalesce(body->>'catalog_number','')) not between 1 and 100
  or length(coalesce(body->>'name','')) not between 2 and 180 or (length(body->>'category')<>0 and length(body->>'category') not between 2 and 100)
  or length(body->>'description')>4000 or coalesce(body->>'product_kind','') not in ('capital','disposable') then raise exception 'Complete the manufacturer, catalog/SKU, name and product type within the displayed limits.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('product-submit:'||p_id::text,0));
 select * into r from public.product_submissions where id=p_id;
 if found then
  if r.archived_at is not null or r.facility_id<>p_facility_id or r.requested_by<>auth.uid() or r.duplicate_acknowledged is distinct from coalesce(p_product->'duplicate_acknowledged'='true'::jsonb,false) or body<>jsonb_build_object('manufacturer',r.manufacturer,'catalog_number',r.catalog_number,'name',r.name,'category',r.category,'description',r.description,'product_kind',r.product_kind) then raise exception 'Submission changed. Reload before submitting again.' using errcode='42501'; end if;
  return r.id;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('product-facility:'||p_facility_id::text,0));
 select * into r from public.product_submissions where facility_id=p_facility_id and status='pending'
  and normalized_manufacturer=public.normalize_identity(body->>'manufacturer') and normalized_catalog_number=public.normalize_identity(body->>'catalog_number');
 if found then return r.id; end if;
 if jsonb_array_length(public.product_submission_duplicates(p_facility_id,body->>'manufacturer',body->>'catalog_number'))>0 and p_product->'duplicate_acknowledged' is distinct from 'true'::jsonb then raise exception 'This product already exists. Use the catalog product or confirm that you want to submit anyway.' using errcode='22023';end if;
 if not private.unlimited_test_inventory(p_facility_id) and (select count(*) from public.product_submissions where facility_id=p_facility_id and created_at>clock_timestamp()-interval '1 day')>=20 then raise exception 'Product submission limit reached. Try again tomorrow.' using errcode='22023'; end if;
 insert into public.product_submissions(id,facility_id,requested_by,manufacturer,catalog_number,name,category,description,product_kind,duplicate_acknowledged)
 values(p_id,p_facility_id,auth.uid(),body->>'manufacturer',body->>'catalog_number',body->>'name',body->>'category',body->>'description',body->>'product_kind',coalesce(p_product->'duplicate_acknowledged'='true'::jsonb,false));
 return p_id;
end;$$;

create function public.edit_product_submission(p_id uuid,p_revision integer,p_product jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare r public.product_submissions;body jsonb;
begin
 perform private.require_account_administrator();
 select * into r from public.product_submissions where id=p_id for update;
 if r.id is null or r.revision is distinct from p_revision or r.status not in ('pending','rejected') or r.archived_at is not null then raise exception 'Submission changed. Refresh before editing.' using errcode='22023';end if;
 body:=jsonb_build_object('manufacturer',btrim(p_product->>'manufacturer'),'catalog_number',btrim(p_product->>'catalog_number'),'name',btrim(p_product->>'name'),'category',btrim(coalesce(p_product->>'category','')),'description',coalesce(p_product->>'description',r.description),'product_kind',p_product->>'product_kind');
 if p_product is null or jsonb_typeof(p_product)<>'object' or length(coalesce(body->>'manufacturer','')) not between 2 and 120 or length(coalesce(body->>'catalog_number','')) not between 1 and 100 or length(coalesce(body->>'name','')) not between 2 and 180 or (length(body->>'category')<>0 and length(body->>'category') not between 2 and 100) or length(body->>'description')>4000 or coalesce(body->>'product_kind','') not in ('capital','disposable') then raise exception 'Complete the manufacturer, SKU, name and product type within the displayed limits.' using errcode='22023';end if;
 if r.status='pending' and exists(select 1 from public.product_submissions where id<>r.id and facility_id=r.facility_id and status='pending' and normalized_manufacturer=public.normalize_identity(body->>'manufacturer') and normalized_catalog_number=public.normalize_identity(body->>'catalog_number')) then raise exception 'Another pending request from this facility has that manufacturer and SKU.' using errcode='22023';end if;
 update public.product_submissions set manufacturer=body->>'manufacturer',catalog_number=body->>'catalog_number',name=body->>'name',category=body->>'category',description=body->>'description',product_kind=body->>'product_kind',revision=revision+1 where id=p_id;
end;$$;
create function public.archive_product_submission(p_id uuid,p_revision integer) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform private.require_account_administrator();
 update public.product_submissions set archived_at=clock_timestamp(),revision=revision+1 where id=p_id and revision=p_revision and status='rejected' and archived_at is null;
 if not found then raise exception 'Only an unchanged rejected request can be removed. Refresh and retry.' using errcode='22023';end if;
end;$$;
create function public.product_submission_review_queue(p_status text default 'pending',p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 perform private.require_account_administrator();
 if p_status is null or p_status not in ('pending','approved','rejected') or p_page is null or p_page not between 1 and 100000 then raise exception 'Choose a valid status and page.' using errcode='22023';end if;
 with items as (select s.*,f.name as facility_name,
 (select p.id from public.products p join public.manufacturers m on m.id=p.manufacturer_id where p.archived_at is null and m.normalized_name=s.normalized_manufacturer and p.normalized_catalog_number=s.normalized_catalog_number limit 1) as existing_product_id,
 (select count(*) from public.product_submissions other where other.id<>s.id and other.archived_at is null and other.status='pending' and other.normalized_manufacturer=s.normalized_manufacturer and other.normalized_catalog_number=s.normalized_catalog_number) as matching_requests
 from public.product_submissions s join public.facilities f on f.id=s.facility_id where s.status=p_status and s.archived_at is null),paged as(select * from items order by created_at desc,id limit 20 offset (p_page-1)*20)
 select jsonb_build_object('total',(select count(*) from items),'items',coalesce((select jsonb_agg(to_jsonb(paged) order by created_at desc,id) from paged),'[]'::jsonb)) into result;return result;
end;$$;
revoke all on function public.edit_product_submission(uuid,integer,jsonb),public.archive_product_submission(uuid,integer),public.product_submission_review_queue(text,integer) from public,anon;
grant execute on function public.edit_product_submission(uuid,integer,jsonb),public.archive_product_submission(uuid,integer),public.product_submission_review_queue(text,integer) to authenticated;
alter table private.email_jobs drop constraint email_jobs_kind_check;
alter table private.email_jobs add constraint email_jobs_kind_check check(kind in ('watchlist','referral','facility_approved','listing_rejected','product_rejected')),
 add column submission_id uuid references public.product_submissions,add column submission_revision integer;
create unique index product_rejection_email_once on private.email_jobs(submission_id,submission_revision) where kind='product_rejected';
create or replace function public.review_product_reference(p_id uuid,p_revision integer,p_decision text,p_note text default '') returns uuid
language plpgsql security definer set search_path='' as $$
declare r public.product_submissions;mid uuid;pid uuid;recipient_id uuid;destination text;
begin
 perform private.require_account_administrator();
 p_note:=btrim(coalesce(p_note,''));
 if p_decision is null or p_decision not in ('approved','rejected') or length(p_note)>1000 or (p_decision='rejected' and length(p_note)<1) then raise exception 'Choose approve or reject. Rejection requires review notes.' using errcode='22023';end if;
 select * into r from public.product_submissions where id=p_id for update;
 if r.id is null or r.archived_at is not null or r.status not in ('pending','rejected') or r.revision is distinct from p_revision or (r.status='rejected' and p_decision='rejected') then raise exception 'This submission changed. Refresh before reviewing.' using errcode='22023';end if;
 if p_decision='approved' then
  insert into public.manufacturers(name) values(r.manufacturer) on conflict(normalized_name) do nothing;
  select id into mid from public.manufacturers where normalized_name=r.normalized_manufacturer;
  if exists(select 1 from public.products where manufacturer_id=mid and normalized_catalog_number=r.normalized_catalog_number and archived_at is not null) then raise exception 'The matching catalog product is archived. Review and restore that product instead of creating a duplicate.' using errcode='22023';end if;
  insert into public.products(manufacturer_id,catalog_number,name,category,description,product_kind,reference_source) values(mid,r.catalog_number,r.name,coalesce(nullif(r.category,''),'Uncategorized'),r.description,r.product_kind,'Administrator-approved seller submission') on conflict(manufacturer_id,normalized_catalog_number) do nothing;
  select id into pid from public.products where manufacturer_id=mid and normalized_catalog_number=r.normalized_catalog_number;
 end if;
 update public.product_submissions set status=p_decision,product_id=pid,reviewed_by=auth.uid(),reviewed_at=clock_timestamp(),review_note=p_note,revision=revision+1 where id=r.id returning * into r;
 if p_decision='rejected' then
  select u.id,to_jsonb(u)->>'email' into recipient_id,destination from auth.users u join public.facilities f on f.id=r.facility_id
  where u.id in (r.requested_by,f.owner_user_id) and private.offer_member_live(u.id,f.id,true)
  order by (u.id=r.requested_by) desc,u.id limit 1;
  if destination is not null then insert into private.email_jobs(kind,user_id,recipient,submission_id,submission_revision,facility_id,payload) values('product_rejected',recipient_id,destination,r.id,r.revision,r.facility_id,jsonb_build_object('product',r.name,'catalog',r.catalog_number,'facility',(select name from public.facilities where id=r.facility_id),'reason',r.review_note)) on conflict do nothing;end if;
 end if;
 return pid;
end;$$;
-- Old workers must never claim job kinds they do not understand.
do $patch$
declare f record;body text;
begin
 for f in select p.prosrc,pg_get_functiondef(p.oid) as definition,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('claim_email_jobs','claim_email_jobs_v2','claim_email_jobs_v3') loop
 body:=replace(f.prosrc,'for job in select * from private.email_jobs where ','for job in select * from private.email_jobs where kind<>''product_rejected'' and (');
 body:=replace(body,'order by created_at for update skip locked limit p_limit loop',') order by created_at for update skip locked limit p_limit loop');
 if body=f.prosrc or strpos(body,'kind<>''product_rejected''')=0 then raise exception 'Email claim source changed: %',f.proname;end if;
 execute replace(f.definition,f.prosrc,body);
 end loop;
end;$patch$;
create function public.claim_email_jobs_v4(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job private.email_jobs;items jsonb:='[]'::jsonb;
begin
 if p_limit is null or p_limit not between 1 and 50 then raise exception 'Invalid batch size.' using errcode='22023';end if;
 for job in select * from private.email_jobs where kind='product_rejected' and (state='pending' or (state='sending' and claimed_at<clock_timestamp()-interval '10 minutes')) order by created_at for update skip locked limit p_limit loop
  if job.attempts>=5 or job.created_at<clock_timestamp()-interval '23 hours' then update private.email_jobs set state='failed' where id=job.id;continue;end if;
  if not exists(select 1 from public.product_submissions s join auth.users u on u.id=job.user_id where s.id=job.submission_id and s.facility_id=job.facility_id and s.status='rejected' and s.archived_at is null and s.revision=job.submission_revision and u.email=job.recipient and private.offer_member_live(u.id,s.facility_id,true) and (s.requested_by=u.id or exists(select 1 from public.facilities f where f.id=s.facility_id and f.owner_user_id=u.id))) then update private.email_jobs set state='cancelled' where id=job.id;continue;end if;
  update private.email_jobs set state='sending',claimed_at=clock_timestamp(),claim_token=gen_random_uuid(),attempts=attempts+1 where id=job.id returning * into job;
  items:=items||jsonb_build_array(jsonb_build_object('id',job.id,'kind',job.kind,'recipient',job.recipient,'listing_id',job.listing_id,'payload',job.payload,'claim_token',job.claim_token));
 end loop;
 if jsonb_array_length(items)<p_limit then items:=items||public.claim_email_jobs_v3(p_limit-jsonb_array_length(items));end if;
 return items;
end;$$;
revoke all on function public.claim_email_jobs_v4(integer) from public,anon,authenticated;
grant execute on function public.claim_email_jobs_v4(integer) to service_role;
commit;
