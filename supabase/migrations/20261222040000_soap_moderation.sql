begin;

create table if not exists public.moderation_removals (
  listing_id uuid primary key,
  seller_id uuid not null,
  title text not null,
  reason text not null,
  remarks text not null,
  alerted boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists removals_by_seller on public.moderation_removals(seller_id,created_at desc);
alter table public.moderation_removals enable row level security;
revoke all on public.moderation_removals from public, anon, authenticated;

create table if not exists public.report_decisions (
  report_id uuid primary key references public.reports(id) on delete cascade,
  dismissed boolean not null default false,
  alerted boolean not null default false
);
alter table public.report_decisions enable row level security;
revoke all on public.report_decisions from public, anon, authenticated;

-- Preserve the ten-person rule, excluding reports already dismissed by Soap.
create or replace function public.check_open_listing_reports() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  item record;
begin
  select id,seller_id,title,status into item from public.listings where id=new.listing_id for update;
  if not found or item.status='deleted' then return new; end if;
  if (select count(distinct r.reporter_id) from public.reports r
      left join public.report_decisions d on d.report_id=r.id
      where r.listing_id=item.id and not coalesce(d.dismissed,false)) >= 10 then
    insert into public.moderation_removals(listing_id,seller_id,title,reason,remarks)
      values(item.id,item.seller_id,item.title,'Removed after 10 community reports','');
    update public.listings set status='deleted',updated_at=now() where id=item.id;
    insert into public.notifications(user_id,type,title,body,listing_id,read)
      values(item.seller_id,'message','Listing Removed',
        'Your listing “' || item.title || '” was removed after 10 community reports.',item.id,false);
  end if;
  return new;
end $$;
revoke all on function public.check_open_listing_reports() from public,anon,authenticated;
drop trigger if exists trg_auto_moderate_reported_listing on public.reports;
drop trigger if exists trg_auto_moderate_report on public.reports;
create trigger trg_auto_moderate_report after insert on public.reports
  for each row execute function public.check_open_listing_reports();

-- Keep a removed item out of relist/edit paths, including privileged publishing RPCs.
create or replace function public.guard_removed_listing() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status <> 'deleted' and exists (
    select 1 from public.moderation_removals where listing_id=new.id
  ) then raise exception 'This listing was removed by moderation.'; end if;
  return new;
end $$;
revoke all on function public.guard_removed_listing() from public, anon, authenticated;
drop trigger if exists guard_removed_listing on public.listings;
create trigger guard_removed_listing before update of status on public.listings
for each row when (old.status='deleted') execute function public.guard_removed_listing();

create or replace function public.my_moderation(p_action text, p_target uuid default null,
  p_reason text default '', p_remarks text default '', p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  owner_id constant uuid := '00000000-0000-4000-8000-000000000000';
  actor uuid := auth.uid();
  item record;
  rows_out jsonb;
begin
  if actor is null or not public.is_caller_not_suspended() then raise exception 'Access denied'; end if;
  if p_action='inbox' then
    select coalesce(jsonb_agg(n),'[]') into rows_out from (
      select listing_id,title,reason,remarks,created_at from public.moderation_removals
      where seller_id=actor order by created_at desc,listing_id limit 20 offset p_offset
    ) n;
    return jsonb_build_object('admin',actor=owner_id,'notices',rows_out);
  end if;
  if actor <> owner_id then raise exception 'Access denied'; end if;

  if p_action='claim_removal' then
    update public.moderation_removals set alerted=true
      where listing_id=p_target and not alerted and created_at>now()-interval '10 minutes'
      returning seller_id,reason into item;
    if found then return to_jsonb(item); end if;
    return null;
  end if;

  if p_action='reports' then
    select coalesce(jsonb_agg(r),'[]') into rows_out from (
      select l.id,l.title,l.slug,l.cover_image_url,l.seller_id,l.status,p.full_name,p.is_suspended,
        count(*) over (partition by l.id) as total, a.id as report_id,a.reason,a.description,a.created_at
      from public.reports a join public.listings l on l.id=a.listing_id
      join public.profiles p on p.id=l.seller_id
      left join public.report_decisions d on d.report_id=a.id
      where not coalesce(d.dismissed,false)
      order by a.created_at desc,a.id limit 20 offset p_offset
    ) r;
    return rows_out;
  elsif p_action='blocked' then
    select coalesce(jsonb_agg(b),'[]') into rows_out from (
      select id,full_name,suspended_at from public.profiles where is_suspended
      order by suspended_at desc,id limit 20 offset p_offset
    ) b;
    return rows_out;
  elsif p_action in ('block','unblock') then
    if p_target=actor then raise exception 'Cannot block yourself'; end if;
    update public.profiles set is_suspended=(p_action='block'),
      suspended_at=case when p_action='block' then now() end
    where id=p_target and is_suspended=(p_action='unblock');
    if not found then raise exception 'Account changed. Refresh and try again.'; end if;
    if p_action='block' then
      delete from public.push_subscriptions where user_id=p_target;
    end if;
    return 'true';
  end if;

  select l.id,l.seller_id,l.title,l.status into item from public.reports r
  join public.listings l on l.id=r.listing_id where r.id=p_target for update of l;
  if not found or exists(select 1 from public.report_decisions where report_id=p_target and dismissed)
    then raise exception 'Report already resolved'; end if;
  if p_action='dismiss' then
    insert into public.report_decisions(report_id,dismissed) values(p_target,true)
    on conflict(report_id) do update set dismissed=true;
  elsif p_action='remove' then
    if item.status='deleted' or p_reason is null or p_reason not in
      ('Spam or misleading information','Scam or fraud','Offensive content','Prohibited item','Duplicate listing','Other')
      or p_remarks is null or length(p_remarks)>500 or (p_reason='Other' and trim(p_remarks)='')
      then raise exception 'Invalid removal'; end if;
    insert into public.moderation_removals(listing_id,seller_id,title,reason,remarks)
      values(item.id,item.seller_id,item.title,p_reason,trim(p_remarks));
    update public.listings set status='deleted',updated_at=now() where id=item.id;
    insert into public.report_decisions(report_id,dismissed)
      select id,true from public.reports where listing_id=item.id
      on conflict(report_id) do update set dismissed=true;
  else raise exception 'Unknown action';
  end if;
  return 'true';
end $$;
revoke all on function public.my_moderation(text,uuid,text,text,integer) from public,anon;
grant execute on function public.my_moderation(text,uuid,text,text,integer) to authenticated;

create or replace function public.claim_report_alert(p_listing uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.report_decisions(report_id,alerted)
    select r.id,true from public.reports r
      join public.listings l on l.id=r.listing_id
      where r.listing_id=p_listing and r.reporter_id=auth.uid()
        and l.status<>'deleted'
        and r.created_at>now()-interval '10 minutes'
    on conflict(report_id) do update set alerted=true
    where not report_decisions.alerted and not report_decisions.dismissed;
  return found;
end $$;
revoke all on function public.claim_report_alert(uuid) from public,anon;
grant execute on function public.claim_report_alert(uuid) to authenticated;
commit;
