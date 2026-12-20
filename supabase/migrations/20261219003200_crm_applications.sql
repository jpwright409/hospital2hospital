begin;
-- A narrowly scoped integration credential, never a project/service-role key.
-- Provision its SHA-256 hash separately. No credential is generated in history.
create table private.crm_credentials (
 id boolean primary key default true check(id), token_hash bytea not null check(octet_length(token_hash)=32),
 enabled boolean not null default false, approvals_enabled boolean not null default false
);
create table private.crm_application_versions (
 facility_id uuid primary key references public.facilities, revision bigint not null default 1
);
insert into private.crm_application_versions(facility_id) select id from public.facilities;
create table private.crm_review_commands (
 id uuid primary key,facility_id uuid not null references public.facilities,actor_id uuid not null references auth.users,
 decision text not null,reason text not null,expected_revision bigint not null,result jsonb not null,
 created_at timestamptz not null default clock_timestamp()
);
create table private.crm_application_alerts (
 id uuid primary key default gen_random_uuid(),facility_id uuid not null references public.facilities,
 recipient text not null check(recipient in ('conner@babursolutions.com','paul@babursolutions.com')),
 state text not null default 'pending' check(state in ('pending','sending','sent','cancelled','failed')),
 attempts integer not null default 0,claim_token uuid,claimed_at timestamptz,provider_id text,
 created_at timestamptz not null default clock_timestamp(),unique(facility_id,recipient)
);
alter table private.crm_credentials enable row level security;
alter table private.crm_application_versions enable row level security;
alter table private.crm_review_commands enable row level security;
alter table private.crm_application_alerts enable row level security;
revoke all on private.crm_credentials,private.crm_application_versions,private.crm_review_commands,private.crm_application_alerts from public,anon,authenticated;

create function private.require_crm(p_token text,p_actor text) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare actor uuid;
begin
 if p_token is null or length(p_token)<>64 or not exists(select 1 from private.crm_credentials where id and enabled and token_hash=sha256(convert_to(p_token,'UTF8'))) then
  raise exception 'Integration access unavailable.' using errcode='42501';end if;
 if p_actor is null or p_actor not in ('conner@babursolutions.com','paul@babursolutions.com') then raise exception 'Reviewer access required.' using errcode='42501';end if;
 select u.id into actor from auth.users u join private.platform_administrators a on a.user_id=u.id and a.active
 where lower(to_jsonb(u)->>'email')=p_actor and u.email_confirmed_at is not null and to_jsonb(u)->>'deleted_at' is null
 and coalesce((to_jsonb(u)->>'banned_until')::timestamptz,'-infinity')<=now()
 and not exists(select 1 from private.account_controls c where c.user_id=u.id and (c.disabled or c.removed_at is not null or c.removal_requested_at is not null));
 if actor is null then raise exception 'Active H2H administrator required.' using errcode='42501';end if;
 return actor;
end;$$;
create function private.crm_bump_application() returns trigger
language plpgsql security definer set search_path='' as $$
declare fid uuid;
begin
 if tg_table_name='facilities' then fid:=new.id;else fid:=new.facility_id;end if;
 insert into private.crm_application_versions(facility_id) values(fid)
 on conflict(facility_id) do update set revision=private.crm_application_versions.revision+1;
 return new;
end;$$;
create trigger crm_facility_version after insert or update on public.facilities for each row execute function private.crm_bump_application();
create trigger crm_application_version after insert or update on private.organization_applications for each row execute function private.crm_bump_application();
create trigger crm_consent_version after insert or update on private.organization_consents for each row execute function private.crm_bump_application();

create function private.crm_application(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',f.id,'revision',v.revision,'name',f.name,'status',f.status,
 'organization_type',f.organization_type,'facility_type',f.facility_type,'city',f.city,'state',f.state,
 'facility_npi',f.facility_npi,'owner_name',p.display_name,'owner_email',to_jsonb(u)->>'email',
 'street_address',a.street_address,'postal_code',a.postal_code,'ein',a.ein,
 'submitted_at',coalesce(a.created_at,f.created_at),'legacy',a.facility_id is null,
 'review_reason',f.review_reason,'reviewed_at',f.reviewed_at,
 'proof_ready',coalesce(d.state='ready',false),'consent',case when c.id is not null then jsonb_build_object(
 'display_name',c.display_name,'email',c.email,'terms_version',c.terms_version,'terms_content',c.terms_content,
 'certification',c.certification,'certification_version',c.certification_version,'accepted_at',c.accepted_at) end)
 from public.facilities f join private.crm_application_versions v on v.facility_id=f.id
 left join auth.users u on u.id=f.owner_user_id left join public.profiles p on p.id=u.id
 left join private.organization_applications a on a.facility_id=f.id
 left join private.organization_proofs d on d.id=a.proof_id and d.facility_id=f.id
 left join private.organization_consents c on c.facility_id=f.id where f.id=p_id;
$$;
create function public.crm_applications_page(p_token text,p_actor text,p_after uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 perform private.require_crm(p_token,p_actor);
 select jsonb_build_object('items',coalesce(jsonb_agg(private.crm_application(items.id) order by items.id),'[]'::jsonb),
 'next',case when count(*)=25 then max(items.id::text) end,
 'approvals_enabled',(select approvals_enabled from private.crm_credentials where id)) into result
 from (select id from public.facilities where p_after is null or id>p_after order by id limit 25) items;
 return result;
end;$$;
create function public.crm_access(p_token text,p_actor text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.require_crm(p_token,p_actor);
 return (select jsonb_build_object('approvals_enabled',approvals_enabled) from private.crm_credentials where id);
end;$$;
create function public.crm_review_application(p_token text,p_actor text,p_command uuid,p_facility uuid,p_revision bigint,p_decision text,p_reason text default '') returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid;previous text;command private.crm_review_commands;result jsonb;reason text:=btrim(coalesce(p_reason,''));
begin
 actor:=private.require_crm(p_token,p_actor);
 if not (select approvals_enabled from private.crm_credentials where id) then raise exception 'CRM approvals are not enabled.' using errcode='42501';end if;
 if p_command is null or p_facility is null or p_revision is null or p_decision is null or p_decision not in ('approved','rejected') or length(reason)>1000 or (p_decision='rejected' and length(reason)<10) then raise exception 'Choose approve or reject and provide 10-1000 characters for rejection.' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-review:'||p_command::text,0));
 select * into command from private.crm_review_commands where id=p_command;
 if found then
  if command.actor_id<>actor or command.facility_id<>p_facility or command.expected_revision<>p_revision or command.decision<>p_decision or command.reason<>reason then raise exception 'Command identity changed.' using errcode='42501';end if;
  return command.result;
 end if;
 if (select count(*) from private.crm_review_commands where actor_id=actor and created_at>clock_timestamp()-interval '1 hour')>=100 then raise exception 'Review limit reached. Try later.' using errcode='22023';end if;
 -- Same lock order as ordinary H2H review. Existing approval/document triggers run.
 select status into previous from public.facilities where id=p_facility for update;
 perform 1 from private.organization_applications where facility_id=p_facility for update;
 perform 1 from private.organization_consents where facility_id=p_facility for update;
 if previous is distinct from 'pending' or not exists(select 1 from private.crm_application_versions where facility_id=p_facility and revision=p_revision) then raise exception 'Application changed. Refresh before reviewing.' using errcode='22023';end if;
 perform private.require_crm(p_token,p_actor);
 update public.facilities set status=p_decision,reviewed_by=actor,reviewed_at=clock_timestamp(),
 approved_at=case when p_decision='approved' then coalesce(approved_at,clock_timestamp()) else approved_at end,
 review_reason=nullif(reason,''),updated_at=clock_timestamp() where id=p_facility;
 insert into private.facility_approval_audit(facility_id,actor_user_id,previous_status,new_status,reason) values(p_facility,actor,previous,p_decision,nullif(reason,''));
 result:=private.crm_application(p_facility);
 insert into private.crm_review_commands(id,facility_id,actor_id,decision,reason,expected_revision,result) values(p_command,p_facility,actor,p_decision,reason,p_revision,result);
 return result;
end;$$;

-- Only future actual organization applications alert. Historical import is silent.
create function private.crm_queue_application_alert() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into private.crm_application_alerts(facility_id,recipient) values(new.facility_id,'conner@babursolutions.com'),(new.facility_id,'paul@babursolutions.com') on conflict do nothing;
 return new;
end;$$;
create trigger crm_new_application_alert after insert on private.organization_applications for each row execute function private.crm_queue_application_alert();
create function public.claim_crm_application_alerts(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job private.crm_application_alerts;items jsonb:='[]'::jsonb;
begin
 if p_limit is null or p_limit not between 1 and 20 then raise exception 'Invalid batch size.' using errcode='22023';end if;
 for job in select * from private.crm_application_alerts where state='pending' or (state='sending' and claimed_at<clock_timestamp()-interval '10 minutes') order by created_at,id for update skip locked limit p_limit loop
  if job.attempts>=5 or job.created_at<clock_timestamp()-interval '23 hours' then update private.crm_application_alerts set state='failed' where id=job.id;continue;end if;
  if not exists(select 1 from auth.users u join private.platform_administrators a on a.user_id=u.id and a.active where lower(to_jsonb(u)->>'email')=job.recipient and u.email_confirmed_at is not null and to_jsonb(u)->>'deleted_at' is null and coalesce((to_jsonb(u)->>'banned_until')::timestamptz,'-infinity')<=now() and not exists(select 1 from private.account_controls c where c.user_id=u.id and (c.disabled or c.removed_at is not null or c.removal_requested_at is not null))) then
   update private.crm_application_alerts set state='cancelled' where id=job.id;continue;end if;
  update private.crm_application_alerts set state='sending',attempts=attempts+1,claim_token=gen_random_uuid(),claimed_at=clock_timestamp() where id=job.id returning * into job;
  items:=items||jsonb_build_array(jsonb_build_object('id',job.id,'kind','application_received','recipient',job.recipient,'claim_token',job.claim_token,'payload',jsonb_build_object('facility',(select name from public.facilities where id=job.facility_id))));
 end loop;
 return items;
end;$$;
create function public.finish_crm_application_alert(p_id uuid,p_token uuid,p_provider_id text default null) returns void
language plpgsql security definer set search_path='' as $$
begin
 update private.crm_application_alerts set state=case when p_provider_id is not null then 'sent' when attempts>=5 then 'failed' else 'pending' end,provider_id=p_provider_id where id=p_id and state='sending' and claim_token=p_token;
 if not found then raise exception 'Alert claim changed.' using errcode='22023';end if;
end;$$;
revoke all on function private.require_crm(text,text),private.crm_bump_application(),private.crm_application(uuid),private.crm_queue_application_alert() from public,anon,authenticated;
revoke all on function public.crm_access(text,text),public.crm_applications_page(text,text,uuid),public.crm_review_application(text,text,uuid,uuid,bigint,text,text) from public,anon,authenticated;
grant execute on function public.crm_access(text,text),public.crm_applications_page(text,text,uuid),public.crm_review_application(text,text,uuid,uuid,bigint,text,text) to anon;
revoke all on function public.claim_crm_application_alerts(integer),public.finish_crm_application_alert(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.claim_crm_application_alerts(integer),public.finish_crm_application_alert(uuid,uuid,text) to service_role;
commit;
