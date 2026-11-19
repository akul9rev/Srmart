-- Apply through an authenticated Supabase SQL connection before deploying the client.
BEGIN;
CREATE OR REPLACE FUNCTION public.save_listing_atomically(p_id uuid, p_patch jsonb, p_images text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE current_row public.listings; patched public.listings; image text;
BEGIN
 SELECT * INTO current_row FROM public.listings WHERE id=p_id FOR UPDATE;
 IF current_row.id IS NULL OR current_row.seller_id IS DISTINCT FROM auth.uid() THEN
   RAISE EXCEPTION 'Listing is unavailable or caller is not its owner';
 END IF;
 IF current_row.specifications ? '_cleanup_claim' THEN RAISE EXCEPTION 'Photo cleanup is in progress. Please retry shortly.'; END IF;
 IF p_images IS NOT NULL THEN
   IF cardinality(p_images)>5 OR cardinality(p_images)<1 THEN RAISE EXCEPTION 'One to five photos required'; END IF;
   FOREACH image IN ARRAY p_images LOOP
     IF image IS NULL OR image !~ '^https?://' THEN RAISE EXCEPTION 'Permanent photo URL required'; END IF;
   END LOOP;
   DELETE FROM public.listing_images WHERE listing_id=p_id;
   INSERT INTO public.listing_images(listing_id,image_url,sort_order)
     SELECT p_id, url, ordinality-1 FROM unnest(p_images) WITH ORDINALITY AS photos(url,ordinality);
 END IF;
 SELECT * INTO patched FROM jsonb_populate_record(current_row,p_patch);
 UPDATE public.listings SET title=patched.title, price=patched.price, category=patched.category,
 condition=patched.condition, description=patched.description, pickup_location=patched.pickup_location,
 negotiable=patched.negotiable,status=patched.status,sold_at=patched.sold_at,auto_delete_at=patched.auto_delete_at,
 cover_image_url=patched.cover_image_url,specifications=patched.specifications,updated_at=now() WHERE id=p_id;
 RETURN jsonb_build_object('success',true);
END; $$;
REVOKE ALL ON FUNCTION public.save_listing_atomically(uuid,jsonb,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_listing_atomically(uuid,jsonb,text[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_listing_cleanup()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF OLD.specifications ? '_cleanup_claim' AND auth.role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'Photo cleanup is in progress. Please retry shortly.';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS guard_listing_cleanup ON public.listings;
CREATE TRIGGER guard_listing_cleanup BEFORE UPDATE OR DELETE ON public.listings
FOR EACH ROW EXECUTE FUNCTION public.guard_listing_cleanup();
COMMIT;
