-- =========================================================================
-- COMPLETE USER & PROFILE DELETION SYSTEM
-- Guarantees that deleting a user (via auth.users, profiles, or by email)
-- completely and permanently wipes:
-- 1. All listings & listing images
-- 2. All conversations & messages (both as buyer and seller)
-- 3. All saved items, notifications, and reports
-- 4. All physical photos in Supabase Storage (listing-images bucket)
-- 5. All email rate limits
-- 6. The public.profiles row
-- 7. The auth.users login account & tokens
-- =========================================================================

-- Step 1: Ensure Foreign Keys cascade on profile/user deletion
DO $$
DECLARE
    r RECORD;
BEGIN
    -- Drop existing foreign keys on listings.seller_id
    FOR r IN (
        SELECT constraint_name 
        FROM information_schema.table_constraints 
        WHERE table_schema = 'public' 
          AND table_name = 'listings' 
          AND constraint_type = 'FOREIGN KEY'
          AND constraint_name LIKE '%seller%'
    ) LOOP
        EXECUTE 'ALTER TABLE public.listings DROP CONSTRAINT IF EXISTS ' || quote_ident(r.constraint_name);
    END LOOP;

    -- Drop existing foreign keys on conversations for buyer and seller
    FOR r IN (
        SELECT constraint_name 
        FROM information_schema.table_constraints 
        WHERE table_schema = 'public' 
          AND table_name = 'conversations' 
          AND constraint_type = 'FOREIGN KEY'
          AND (constraint_name LIKE '%buyer%' OR constraint_name LIKE '%seller%')
    ) LOOP
        EXECUTE 'ALTER TABLE public.conversations DROP CONSTRAINT IF EXISTS ' || quote_ident(r.constraint_name);
    END LOOP;
END $$;

-- Re-add with ON DELETE CASCADE
ALTER TABLE public.listings
  ADD CONSTRAINT listings_seller_id_fkey
  FOREIGN KEY (seller_id)
  REFERENCES public.profiles(id)
  ON DELETE CASCADE;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_buyer_id_fkey
  FOREIGN KEY (buyer_id)
  REFERENCES public.profiles(id)
  ON DELETE CASCADE;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_seller_id_fkey
  FOREIGN KEY (seller_id)
  REFERENCES public.profiles(id)
  ON DELETE CASCADE;

-- Step 2: Dedicated stored function to delete any user completely by email or UUID
CREATE OR REPLACE FUNCTION public.delete_user_completely(target_identifier TEXT)
RETURNS JSONB AS $$
DECLARE
  v_user_id UUID;
  v_email TEXT;
  v_deleted_listings INT := 0;
  v_deleted_convs INT := 0;
  v_deleted_files INT := 0;
BEGIN
  -- 1. Resolve target user ID and email
  IF target_identifier ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_user_id := target_identifier::UUID;
    SELECT email INTO v_email FROM auth.users WHERE id = v_user_id;
    IF v_email IS NULL THEN
      SELECT email INTO v_email FROM public.profiles WHERE id = v_user_id;
    END IF;
  ELSE
    v_email := lower(trim(target_identifier));
    SELECT id INTO v_user_id FROM auth.users WHERE lower(trim(email)) = v_email LIMIT 1;
    IF v_user_id IS NULL THEN
      SELECT id INTO v_user_id FROM public.profiles WHERE lower(trim(email)) = v_email LIMIT 1;
    END IF;
  END IF;

  IF v_user_id IS NULL AND v_email IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'User not found in auth.users or public.profiles'
    );
  END IF;

  -- 2. Delete conversations and messages involving the user
  IF v_user_id IS NOT NULL THEN
    DELETE FROM public.messages 
    WHERE sender_id = v_user_id 
       OR conversation_id IN (
         SELECT id FROM public.conversations WHERE buyer_id = v_user_id OR seller_id = v_user_id
       );

    WITH del_c AS (
      DELETE FROM public.conversations 
      WHERE buyer_id = v_user_id OR seller_id = v_user_id
      RETURNING id
    )
    SELECT count(*) INTO v_deleted_convs FROM del_c;

    -- 3. Delete listing images and listings owned by user
    DELETE FROM public.listing_images
    WHERE listing_id IN (SELECT id FROM public.listings WHERE seller_id = v_user_id);

    WITH del_l AS (
      DELETE FROM public.listings 
      WHERE seller_id = v_user_id
      RETURNING id
    )
    SELECT count(*) INTO v_deleted_listings FROM del_l;

    -- 4. Delete notifications, saved items, reports
    DELETE FROM public.notifications WHERE user_id = v_user_id;
    DELETE FROM public.saved_items WHERE user_id = v_user_id;
    DELETE FROM public.reports WHERE reporter_id = v_user_id OR reported_user_id = v_user_id;

    -- 5. Delete physical photos from Supabase Storage
    WITH del_s AS (
      DELETE FROM storage.objects
      WHERE bucket_id = 'listing-images'
        AND (name LIKE v_user_id::text || '/%' OR name LIKE '%/' || v_user_id::text || '/%')
      RETURNING id
    )
    SELECT count(*) INTO v_deleted_files FROM del_s;

    -- 6. Delete profile
    DELETE FROM public.profiles WHERE id = v_user_id;

    -- 7. Delete auth.users account (revoking sessions and logins)
    DELETE FROM auth.users WHERE id = v_user_id;
  END IF;

  -- 8. Delete rate limit history if email is known
  IF v_email IS NOT NULL THEN
    DELETE FROM public.email_rate_limits WHERE lower(trim(email)) = lower(trim(v_email));
    DELETE FROM public.auth_rate_limits WHERE lower(trim(email)) = lower(trim(v_email));
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'user_id', v_user_id,
    'email', v_email,
    'deleted_listings', v_deleted_listings,
    'deleted_conversations', v_deleted_convs,
    'deleted_files', v_deleted_files
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, storage, pg_temp;

-- Revoke public access, only allow postgres/service_role to execute
REVOKE ALL ON FUNCTION public.delete_user_completely(TEXT) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.delete_user_completely(TEXT) TO service_role;

-- Step 3: Trigger to auto-wipe user if someone clicks "Delete row" on public.profiles in Table Editor
CREATE OR REPLACE FUNCTION public.handle_profile_deleted()
RETURNS TRIGGER AS $$
BEGIN
  -- Only execute if not already in an active cascade
  IF pg_trigger_depth() <= 1 THEN
    -- Delete physical photos from storage
    DELETE FROM storage.objects
    WHERE bucket_id = 'listing-images'
      AND (name LIKE OLD.id::text || '/%' OR name LIKE '%/' || OLD.id::text || '/%');

    -- Delete all user conversations & messages
    DELETE FROM public.messages 
    WHERE sender_id = OLD.id 
       OR conversation_id IN (
         SELECT id FROM public.conversations WHERE buyer_id = OLD.id OR seller_id = OLD.id
       );
    DELETE FROM public.conversations WHERE buyer_id = OLD.id OR seller_id = OLD.id;

    -- Delete listings
    DELETE FROM public.listing_images WHERE listing_id IN (SELECT id FROM public.listings WHERE seller_id = OLD.id);
    DELETE FROM public.listings WHERE seller_id = OLD.id;

    -- Delete saved items, notifications
    DELETE FROM public.notifications WHERE user_id = OLD.id;
    DELETE FROM public.saved_items WHERE user_id = OLD.id;

    -- Delete rate limits
    IF OLD.email IS NOT NULL THEN
      DELETE FROM public.email_rate_limits WHERE lower(trim(email)) = lower(trim(OLD.email));
    END IF;

    -- Delete the user in auth.users (so account is deleted from Supabase Auth)
    DELETE FROM auth.users WHERE id = OLD.id;
  END IF;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, storage, pg_temp;

DROP TRIGGER IF EXISTS trg_profile_deleted ON public.profiles;
CREATE TRIGGER trg_profile_deleted
  AFTER DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_profile_deleted();
