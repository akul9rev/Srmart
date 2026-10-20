-- =========================================================================
-- SRMART — PRE-LAUNCH COMPREHENSIVE SECURITY & SCHEMA HARDENING
-- Run this script in the Supabase Dashboard SQL Editor before launch.
-- Safe, idempotent, and non-destructive.
-- =========================================================================

-- 1. UPDATE LISTINGS CATEGORY & CONDITION CONSTRAINTS
-- Ensures student submissions for 'Flat Deals', 'Bike & Scooty', and flat furnishing options never trigger constraint errors.
DO $$
BEGIN
  ALTER TABLE public.listings DROP CONSTRAINT IF EXISTS listings_category_check;
  ALTER TABLE public.listings ADD CONSTRAINT listings_category_check CHECK (
    category IN (
      'Flat Deals',
      'Lab & Uniforms',
      'Projects',
      'Books & Notes',
      'Books',
      'Calculators',
      'Bike & Scooty',
      'Cycles & Transport',
      'Furniture',
      'Hostel Essentials',
      'Flat Essentials',
      'Electronics',
      'Clothing & Accessories',
      'Sports & Fitness',
      'Other'
    )
  );

  ALTER TABLE public.listings DROP CONSTRAINT IF EXISTS listings_condition_check;
  ALTER TABLE public.listings ADD CONSTRAINT listings_condition_check CHECK (
    condition IN (
      'Brand New',
      'Like New',
      'Excellent',
      'Good',
      'Fair',
      'Used',
      'Furnished',
      'Semi-Furnished',
      'Ultra-Furnished',
      'Unfurnished'
    )
  );
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Constraint update notice: %', SQLERRM;
END $$;


-- 2. HARDEN STORAGE BUCKET (5 MB LIMIT + RESTRICTED IMAGE MIME TYPES)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) 
VALUES (
  'listing-images',
  'listing-images',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO UPDATE SET
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'];


-- 3. STORAGE FOLDER ISOLATION POLICIES (Users can only upload/modify their own user ID folder)
DROP POLICY IF EXISTS "Public Read Access on listing-images" ON storage.objects;
CREATE POLICY "Public Read Access on listing-images"
  ON storage.objects FOR SELECT USING (bucket_id = 'listing-images');

DROP POLICY IF EXISTS "Authenticated Users Upload to listing-images" ON storage.objects;
CREATE POLICY "Authenticated Users Upload to listing-images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'listing-images' AND
    (storage.foldername(name))[1] = auth.uid()::text AND
    (lower(storage.extension(name)) IN ('jpg', 'jpeg', 'png', 'webp', 'gif'))
  );

DROP POLICY IF EXISTS "Users Update Own listing-images" ON storage.objects;
CREATE POLICY "Users Update Own listing-images"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'listing-images' AND
    (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'listing-images' AND
    (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Users Delete Own listing-images" ON storage.objects;
CREATE POLICY "Users Delete Own listing-images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'listing-images' AND
    (storage.foldername(name))[1] = auth.uid()::text
  );


-- 4. VALIDATE LISTING IMAGE ORIGIN & SELLER FOLDER MATCHING
CREATE OR REPLACE FUNCTION public.validate_listing_image_url()
RETURNS TRIGGER AS $$
DECLARE
  v_seller_id UUID;
BEGIN
  IF NOT (
    NEW.image_url ~* '^https://[a-zA-Z0-9-]+\.supabase\.co/storage/v1/object/public/listing-images/'
    OR NEW.image_url ~* '^https://images\.unsplash\.com/'
    OR NEW.image_url ~* '^https://res\.cloudinary\.com/'
    OR NEW.image_url ~* '^/images/'
  ) THEN
    RAISE EXCEPTION 'Invalid image URL domain or path. Images must be hosted on trusted storage.';
  END IF;

  -- Ensure Supabase Storage paths strictly match the listing seller ID
  IF NEW.image_url ~* '^https://[a-zA-Z0-9-]+\.supabase\.co/storage/v1/object/public/listing-images/' THEN
    SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = NEW.listing_id;
    IF v_seller_id IS NOT NULL THEN
      IF NOT (NEW.image_url ~* ('^https://[a-zA-Z0-9-]+\.supabase\.co/storage/v1/object/public/listing-images/' || v_seller_id::text || '/')) THEN
        RAISE EXCEPTION 'Listing image path must match the listing seller ID.';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_listing_image_url ON public.listing_images;
CREATE TRIGGER trg_validate_listing_image_url
  BEFORE INSERT OR UPDATE ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_listing_image_url();


-- 5. STUDENT PII PRIVACY PROTECTION (Profiles Column-Level Revocation)
-- Hide student emails and phone numbers from public/anon and authenticated clients
REVOKE SELECT ON public.profiles FROM anon, authenticated;
GRANT SELECT (id, full_name, department, year_of_study, avatar_url, created_at, updated_at) ON public.profiles TO anon, authenticated;

-- Prevent direct email alteration by client
REVOKE UPDATE (email) ON public.profiles FROM authenticated;
GRANT UPDATE (full_name, department, year_of_study, phone, avatar_url, updated_at) ON public.profiles TO authenticated;

-- Ensure auth_rate_limits table is completely inaccessible to clients
REVOKE ALL ON public.auth_rate_limits FROM anon, authenticated;


-- 6. MESSAGES: SERVER-SIDE SECURE UNSEND RPC (SECURITY DEFINER)
DROP FUNCTION IF EXISTS public.unsend_message(UUID);
DROP FUNCTION IF EXISTS public.unsend_message(UUID, UUID);
DROP FUNCTION IF EXISTS public.unsend_message(UUID, UUID, TEXT);

CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID DEFAULT NULL,
  p_conversation_id UUID DEFAULT NULL,
  p_text TEXT DEFAULT NULL
)
RETURNS boolean AS $$
DECLARE
  v_conv_id UUID := p_conversation_id;
  v_found_conv_id UUID;
  v_sender_id UUID;
  v_last_text TEXT;
  v_last_time TIMESTAMPTZ;
  v_count INT;
BEGIN
  -- 1. Hard delete by message ID if provided, enforcing sender authorization
  IF p_message_id IS NOT NULL THEN
    SELECT conversation_id, sender_id INTO v_found_conv_id, v_sender_id
    FROM public.messages
    WHERE id = p_message_id;

    IF v_found_conv_id IS NOT NULL THEN
      v_conv_id := v_found_conv_id;
    END IF;

    -- Enforce that an authenticated user can only unsend their own messages
    IF auth.uid() IS NOT NULL AND v_sender_id IS NOT NULL AND v_sender_id <> auth.uid() THEN
      RAISE EXCEPTION 'Unauthorized: only the original sender can unsend this message.';
    END IF;

    DELETE FROM public.messages WHERE id = p_message_id;
  END IF;

  -- 2. Hard delete by text content if provided, scoped to the caller's messages
  IF v_conv_id IS NOT NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    DELETE FROM public.messages
    WHERE conversation_id = v_conv_id
      AND (auth.uid() IS NULL OR sender_id = auth.uid())
      AND (
        text = p_text 
        OR TRIM(text) = TRIM(p_text)
        OR text = ('[IMAGE: ' || p_text || ']')
      );
  ELSIF v_conv_id IS NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    SELECT conversation_id INTO v_conv_id
    FROM public.messages
    WHERE (auth.uid() IS NULL OR sender_id = auth.uid())
      AND (text = p_text OR TRIM(text) = TRIM(p_text))
    LIMIT 1;

    DELETE FROM public.messages
    WHERE (auth.uid() IS NULL OR sender_id = auth.uid())
      AND (text = p_text OR TRIM(text) = TRIM(p_text));
  END IF;

  -- 3. Safely update conversation last_message snippet
  BEGIN
    IF v_conv_id IS NOT NULL THEN
      SELECT count(*) INTO v_count
      FROM public.messages
      WHERE conversation_id = v_conv_id;

      IF v_count = 0 THEN
        UPDATE public.conversations
        SET last_message = '',
            last_message_at = NULL
        WHERE id = v_conv_id;
      ELSE
        SELECT text, created_at INTO v_last_text, v_last_time
        FROM public.messages
        WHERE conversation_id = v_conv_id
        ORDER BY created_at DESC, id DESC
        LIMIT 1;

        UPDATE public.conversations
        SET last_message = COALESCE(v_last_text, ''),
            last_message_at = v_last_time
        WHERE id = v_conv_id;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- 4. Clean up any orphaned or matching message notifications
  BEGIN
    IF p_message_id IS NOT NULL THEN
      DELETE FROM public.notifications WHERE message_id = p_message_id;
    END IF;

    IF v_conv_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.messages
        WHERE conversation_id = v_conv_id
          AND read = false
      ) THEN
        DELETE FROM public.notifications
        WHERE conversation_id = v_conv_id
          AND type = 'message'
          AND read = false;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID,
  p_conversation_id UUID
)
RETURNS boolean AS $$
BEGIN
  RETURN public.unsend_message(p_message_id, p_conversation_id, NULL);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID
)
RETURNS boolean AS $$
BEGIN
  RETURN public.unsend_message(p_message_id, NULL, NULL);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID, UUID, TEXT) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID, UUID) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID) TO authenticated, service_role;

-- 7. RPC PERMISSIONS (Safely grant only if functions exist)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'get_my_private_profile') THEN
    GRANT EXECUTE ON FUNCTION public.get_my_private_profile() TO authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'check_login_rate_limit') THEN
    GRANT EXECUTE ON FUNCTION public.check_login_rate_limit(text) TO anon, authenticated;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'record_login_attempt') THEN
    GRANT EXECUTE ON FUNCTION public.record_login_attempt(text, boolean) TO anon, authenticated;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'RPC permission grant notice: %', SQLERRM;
END $$;
