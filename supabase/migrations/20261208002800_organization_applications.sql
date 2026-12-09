begin;
alter table public.facilities add column organization_type text not null default 'healthcare' check(organization_type in ('healthcare','training','charity'));
-- Existing healthcare records retain their current approval; no historical consent is invented.
create table private.organization_applications (
 facility_id uuid primary key references public.facilities,submitted_by uuid not null references auth.users,
 organization_type text not null check(organization_type in ('healthcare','training','charity')),
 street_address text not null check(length(btrim(street_address)) between 2 and 200),postal_code text not null check(postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'),
 ein text check(ein ~ '^[0-9]{9}$'),proof_id uuid,created_at timestamptz not null default clock_timestamp()
);
alter table private.organization_applications enable row level security;
revoke all on private.organization_applications from public,anon,authenticated;
create table private.organization_consents (
 id uuid primary key default gen_random_uuid(),facility_id uuid not null unique references public.facilities,user_id uuid not null references auth.users,
 display_name text not null,email text not null,terms_version text not null,terms_content text not null,certification text not null,
 accepted_at timestamptz not null default clock_timestamp(),ip_address inet,
 ip_note text not null default 'Not collected: no trusted application-only IP channel configured.'
);
alter table private.organization_consents enable row level security;
revoke all on private.organization_consents from public,anon,authenticated;
create table private.organization_proofs (
 id uuid primary key default gen_random_uuid(),facility_id uuid not null references public.facilities,uploaded_by uuid not null references auth.users,
 object_path text not null unique,mime_type text not null check(mime_type in ('application/pdf','image/jpeg','image/png')),
 size_bytes integer not null check(size_bytes between 1 and 3000000),state text not null default 'pending' check(state in ('pending','ready')),
 created_at timestamptz not null default clock_timestamp()
);
alter table private.organization_proofs enable row level security;
revoke all on private.organization_proofs from public,anon,authenticated;
create function public.onboard_organization(p_request_id uuid,p_name text,p_city text,p_state text,p_facility_type text,p_contact jsonb,p_registration jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare fid uuid;kind text:=p_registration->>'organization_type';existing public.facilities;app private.organization_applications;
begin
 perform private.require_enabled_account();
 if auth.uid() is null or not exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) then raise exception 'Confirm your email before applying.' using errcode='42501';end if;
 if p_request_id is null or p_registration is null or kind is null or kind not in ('healthcare','training','charity')
 or length(btrim(coalesce(p_registration->>'street_address',''))) not between 2 and 200
 or coalesce(p_registration->>'postal_code','') !~ '^[0-9]{5}(-[0-9]{4})?$'
 or (kind='healthcare' and coalesce(p_registration->>'facility_npi','') !~ '^[0-9]{10}$')
 or (kind<>'healthcare' and coalesce(p_registration->>'ein','') !~ '^[0-9]{9}$')
 or p_registration->'authorized_facility' is distinct from 'true'::jsonb or p_registration->'terms_accepted' is distinct from 'true'::jsonb
 or p_registration->>'terms_version' is distinct from 'placeholder-2026-11-04' then raise exception 'Complete the organization type, address, identification and existing registration declarations.' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into existing from public.facilities where onboarding_request_id=p_request_id;
 if found then
  if existing.owner_user_id<>auth.uid() then raise exception 'Application unavailable.' using errcode='42501';end if;
  select * into app from private.organization_applications where facility_id=existing.id;
  if existing.owner_user_id<>auth.uid() or existing.name is distinct from btrim(p_name) or existing.city is distinct from btrim(p_city) or existing.state is distinct from upper(btrim(p_state)) or app.organization_type is distinct from kind or app.street_address is distinct from btrim(p_registration->>'street_address') or app.postal_code is distinct from p_registration->>'postal_code' or app.ein is distinct from (case when kind<>'healthcare' then p_registration->>'ein' end) or existing.facility_npi is distinct from (case when kind='healthcare' then p_registration->>'facility_npi' end) then raise exception 'This application changed. Start a new application or contact support.' using errcode='22023';end if;
  return existing.id;
 end if;
 fid:=public.onboard_facility_with_contacts(p_name,p_city,p_state,case when kind='healthcare' then p_facility_type else 'other' end,p_request_id,p_contact);
 update public.facilities set organization_type=kind,facility_npi=case when kind='healthcare' then p_registration->>'facility_npi' end,registration_certified_by=auth.uid(),registration_terms_version='placeholder-2026-11-04',registration_accepted_at=clock_timestamp() where id=fid;
 insert into private.organization_applications(facility_id,submitted_by,organization_type,street_address,postal_code,ein) values(fid,auth.uid(),kind,btrim(p_registration->>'street_address'),p_registration->>'postal_code',case when kind<>'healthcare' then p_registration->>'ein' end);
 insert into private.organization_consents(facility_id,user_id,display_name,email,terms_version,terms_content,certification)
 select fid,u.id,coalesce(p.display_name,''),coalesce(to_jsonb(u)->>'email',''),'placeholder-2026-11-04','Terms and Conditions','I certify that I am an authorized employee/officer of this facility with authority to register this account.' from auth.users u join public.profiles p on p.id=u.id where u.id=auth.uid();
 return fid;
end;$$;
revoke all on function public.onboard_organization(uuid,text,text,text,text,jsonb,jsonb) from public,anon;
grant execute on function public.onboard_organization(uuid,text,text,text,text,jsonb,jsonb) to authenticated;
create function public.organization_application(p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.require_enabled_account();
 if auth.uid() is null or not exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) or not (public.is_platform_administrator() or exists(select 1 from public.facilities f join public.facility_memberships m on m.facility_id=f.id where f.id=p_facility_id and f.owner_user_id=auth.uid() and m.user_id=auth.uid() and m.role='owner' and m.status='active')) then raise exception 'Application access required.' using errcode='42501';end if;
 return (select jsonb_build_object('organization_type',a.organization_type,'street_address',a.street_address,'postal_code',a.postal_code,'ein',a.ein,'proof_path',case when d.state='ready' then d.object_path end,'proof_ready',coalesce(d.state='ready',false),'terms',to_jsonb(c)) from private.organization_applications a left join private.organization_proofs d on d.id=a.proof_id left join private.organization_consents c on c.facility_id=a.facility_id where a.facility_id=p_facility_id);
end;$$;
revoke all on function public.organization_application(uuid) from public,anon;
grant execute on function public.organization_application(uuid) to authenticated;
create function public.reserve_organization_proof(p_facility_id uuid,p_mime text,p_size integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare app private.organization_applications;d private.organization_proofs;pid uuid:=gen_random_uuid();
begin
 perform private.require_enabled_account();
 perform 1 from public.facilities f join public.facility_memberships m on m.facility_id=f.id where f.id=p_facility_id and f.status='pending' and f.owner_user_id=auth.uid() and m.user_id=auth.uid() and m.role='owner' and m.status='active' and exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) for update of f;
 if not found then raise exception 'Only the pending application owner may upload proof.' using errcode='42501';end if;
 select * into app from private.organization_applications where facility_id=p_facility_id for update;
 if app.organization_type is null or app.organization_type='healthcare' or p_mime is null or p_mime not in ('application/pdf','image/jpeg','image/png') or p_size is null or p_size not between 1 and 3000000 then raise exception 'Choose a PDF, JPEG or PNG proof document up to 3 MB.' using errcode='22023';end if;
 if (select count(*) from private.organization_proofs where facility_id=p_facility_id and created_at>clock_timestamp()-interval '1 day')>=10 then raise exception 'Upload limit reached. Try again tomorrow.' using errcode='22023';end if;
 insert into private.organization_proofs(id,facility_id,uploaded_by,object_path,mime_type,size_bytes) values(pid,p_facility_id,auth.uid(),p_facility_id::text||'/'||pid::text||case p_mime when 'application/pdf' then '.pdf' when 'image/jpeg' then '.jpg' else '.png' end,p_mime,p_size) returning * into d;
 return jsonb_build_object('id',d.id,'object_path',d.object_path);
end;$$;
create function public.finish_organization_proof(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare d private.organization_proofs;
begin
 perform private.require_enabled_account();
 select * into d from private.organization_proofs where id=p_id;
 perform 1 from public.facilities where id=d.facility_id and owner_user_id=auth.uid() and status='pending' for update;
 if not found or d.uploaded_by is distinct from auth.uid() or not public.organization_proof_allowed(d.object_path,'insert') then raise exception 'Upload permission changed.' using errcode='42501';end if;
 if not exists(select 1 from storage.objects where bucket_id='organization-proofs' and name=d.object_path and metadata->>'mimetype'=d.mime_type and (metadata->>'size')::integer=d.size_bytes) then raise exception 'Upload not found. Retry the document upload.' using errcode='22023';end if;
 update private.organization_proofs set state='ready' where id=p_id;
 update private.organization_applications set proof_id=p_id where facility_id=d.facility_id;
end;$$;
create function public.organization_proof_allowed(p_path text,p_operation text) returns boolean
language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) and public.account_access_enabled() and exists(select 1 from private.organization_proofs d join public.facilities f on f.id=d.facility_id where d.object_path=p_path and
 ((p_operation='select' and d.state='ready' and (public.is_platform_administrator() or (f.owner_user_id=auth.uid() and exists(select 1 from public.facility_memberships m where m.facility_id=f.id and m.user_id=auth.uid() and m.role='owner' and m.status='active'))))
 or (p_operation='insert' and d.state='pending' and d.uploaded_by=auth.uid() and f.owner_user_id=auth.uid() and f.status='pending' and exists(select 1 from public.facility_memberships m where m.facility_id=f.id and m.user_id=auth.uid() and m.role='owner' and m.status='active'))));
$$;
revoke all on function public.reserve_organization_proof(uuid,text,integer),public.finish_organization_proof(uuid),public.organization_proof_allowed(text,text) from public,anon;
grant execute on function public.reserve_organization_proof(uuid,text,integer),public.finish_organization_proof(uuid),public.organization_proof_allowed(text,text) to authenticated;
grant execute on function public.organization_proof_allowed(text,text) to anon;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('organization-proofs','organization-proofs',false,3000000,array['application/pdf','image/jpeg','image/png']);
create policy organization_proof_read on storage.objects for select to authenticated using(bucket_id='organization-proofs' and public.organization_proof_allowed(name,'select'));
create policy organization_proof_upload on storage.objects for insert to authenticated with check(bucket_id='organization-proofs' and public.organization_proof_allowed(name,'insert'));
create policy organization_proof_read_fence on storage.objects as restrictive for select to anon,authenticated using(bucket_id<>'organization-proofs' or public.organization_proof_allowed(name,'select'));
create policy organization_proof_upload_fence on storage.objects as restrictive for insert to anon,authenticated with check(bucket_id<>'organization-proofs' or public.organization_proof_allowed(name,'insert'));
create policy organization_proof_update_fence on storage.objects as restrictive for update to anon,authenticated using(bucket_id<>'organization-proofs') with check(bucket_id<>'organization-proofs');
create policy organization_proof_delete_fence on storage.objects as restrictive for delete to anon,authenticated using(bucket_id<>'organization-proofs');
create function private.validate_organization_approval() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.organization_type is distinct from old.organization_type and not (old.status='pending' and new.status='pending' and new.owner_user_id=auth.uid() and not exists(select 1 from private.organization_applications where facility_id=new.id)) then raise exception 'Organization type is immutable; use a reviewed new application.' using errcode='42501';end if;
 if new.status='approved' and old.status<>'approved' and new.organization_type<>'healthcare' and not exists(select 1 from private.organization_applications a join private.organization_proofs d on d.id=a.proof_id where a.facility_id=new.id and a.organization_type=new.organization_type and d.facility_id=new.id and d.state='ready') then raise exception 'Review the required private proof before approval.' using errcode='22023';end if;
 return new;
end;$$;
revoke all on function private.validate_organization_approval() from public,anon,authenticated;
create trigger validate_organization_approval before update on public.facilities for each row execute function private.validate_organization_approval();
create or replace function private.require_inventory_manager(p_facility_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare f public.facilities; m public.facility_memberships;
begin
  perform private.require_enabled_account();
  select * into f from public.facilities where id=p_facility_id for share;
  select * into m from public.facility_memberships where facility_id=p_facility_id and user_id=auth.uid() for share;
  if auth.uid() is null or f.status is distinct from 'approved' or f.organization_type<>'healthcare' or m.status is distinct from 'active'
    or not (m.role='inventory_editor' or (m.role='owner' and f.owner_user_id=auth.uid())) then
    raise exception 'An approved facility and active owner or inventory editor membership are required.' using errcode='42501';
  end if;
  if not exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) then
    raise exception 'Confirm your email before managing inventory.' using errcode='42501';
  end if;
end;
$$;
create or replace function public.inventory_can_view(p_facility_id uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
begin perform private.require_enabled_account();return exists(select 1 from public.facility_memberships m join public.facilities f on f.id=m.facility_id where m.facility_id=p_facility_id and m.user_id=auth.uid() and m.status='active' and f.organization_type='healthcare' and (m.role='inventory_editor' or (m.role='owner' and f.owner_user_id=auth.uid())));end;$$;
-- Keep the legacy signature, routing it through all new application validation.
create or replace function public.onboard_facility_with_registration(p_name text,p_city text,p_state text,p_facility_type text,p_request_id uuid,p_contact jsonb,p_registration jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
begin return public.onboard_organization(p_request_id,p_name,p_city,p_state,p_facility_type,p_contact,p_registration);end;$$;
create table private.signup_consents (
 user_id uuid primary key references auth.users,display_name text not null,email text not null,organization_type text not null,
 terms_version text not null,terms_content text not null,certification text not null,accepted_at timestamptz not null default clock_timestamp(),
 ip_address inet,ip_note text not null default 'Not collected: no trusted application-only IP channel configured.'
);
alter table private.signup_consents enable row level security;
revoke all on private.signup_consents from public,anon,authenticated;
create function private.capture_signup_consent() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.raw_user_meta_data->>'organization_type' in ('healthcare','training','charity') and new.raw_user_meta_data->>'terms_version'='placeholder-2026-11-04' and new.raw_user_meta_data->>'terms_accepted'='true' and new.raw_user_meta_data->>'authorized_facility'='true' then
 insert into private.signup_consents(user_id,display_name,email,organization_type,terms_version,terms_content,certification)
 values(new.id,left(coalesce(new.raw_user_meta_data->>'display_name',''),120),coalesce(to_jsonb(new)->>'email',''),new.raw_user_meta_data->>'organization_type','placeholder-2026-11-04','Terms and Conditions','I certify that I am an authorized employee/officer of this facility with authority to register this account.');
 end if;return new;
end;$$;
revoke all on function private.capture_signup_consent() from public,anon,authenticated;
create trigger capture_signup_consent after insert on auth.users for each row execute function private.capture_signup_consent();
commit;
