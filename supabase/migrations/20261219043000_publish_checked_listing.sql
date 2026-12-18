-- Only the moderation function may publish a checked draft. Photos and listing
-- commit together, and the existing daily limit trigger runs on insert.
begin;
create or replace function public.publish_checked_listing(p_owner uuid, p_draft jsonb, p_images text[])
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare saved public.listings%rowtype;
begin
  if not exists (select 1 from public.profiles where id=p_owner and is_suspended=false)
     or coalesce(cardinality(p_images),0) not between 1 and 5 then
    raise exception 'Invalid seller or photos';
  end if;
  insert into public.listings(seller_id,slug,title,category,price,condition,description,
    pickup_location,negotiable,specifications,cover_image_url,status)
  values(p_owner,p_draft->>'slug',p_draft->>'title',p_draft->>'category',
    (p_draft->>'price')::numeric,p_draft->>'condition',p_draft->>'description',
    p_draft->>'pickup_location',(p_draft->>'negotiable')::boolean,
    p_draft->'specifications',p_draft->>'cover_image_url','available')
  returning * into saved;
  insert into public.listing_images(listing_id,image_url,sort_order)
  select saved.id,url,position_no-1 from unnest(p_images) with ordinality as photos(url,position_no);
  if not exists(select 1 from public.listings where id=saved.id and status='available') then
    raise exception 'Publication could not be confirmed';
  end if;
  return jsonb_build_object('id',saved.id,'created_at',saved.created_at,'updated_at',saved.updated_at);
end;
$$;
revoke all on function public.publish_checked_listing(uuid,jsonb,text[]) from public,anon,authenticated;
grant execute on function public.publish_checked_listing(uuid,jsonb,text[]) to service_role;
commit;
