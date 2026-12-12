-- =========================================================================
-- SRMART SUPABASE HARDENED DATABASE SCHEMA & ROW LEVEL SECURITY (RLS) POLICIES
-- Paste this script into your Supabase Dashboard SQL Editor & click Run
-- =========================================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Grant schema usage to Supabase roles (table/function grants are applied explicitly below)
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- =========================================================================
-- 1. PROFILES TABLE
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL CHECK (char_length(full_name) BETWEEN 1 AND 100),
  email TEXT NOT NULL UNIQUE,
  department TEXT NOT NULL DEFAULT 'Engineering',
  year_of_study TEXT NOT NULL DEFAULT 'Student',
  phone TEXT,
  avatar_url TEXT,
  is_suspended BOOLEAN NOT NULL DEFAULT false,
  suspended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Defensive Alterations for existing databases
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Profiles are viewable by authenticated users" ON public.profiles;
DROP POLICY IF EXISTS "Profiles are viewable by everyone" ON public.profiles;
DROP POLICY IF EXISTS "Public profiles are viewable by everyone" ON public.profiles;
CREATE POLICY "Public profiles are viewable by everyone"
  ON public.profiles FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "Allow users to insert profiles" ON public.profiles;
DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
CREATE POLICY "Users can insert their own profile"
  ON public.profiles FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Allow users to update profiles" ON public.profiles;
DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile"
  ON public.profiles FOR UPDATE TO authenticated 
  USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- Revoke all broad client privileges on profiles before re-granting strict non-PII columns
REVOKE ALL ON public.profiles FROM anon, authenticated;
REVOKE SELECT ON public.profiles FROM anon, authenticated;
GRANT SELECT (id, full_name, department, year_of_study, avatar_url, is_suspended, created_at, updated_at) ON public.profiles TO anon, authenticated;

-- Allow authenticated users to insert & update their own non-sensitive profile fields
GRANT INSERT (id, full_name, email, department, year_of_study, phone, avatar_url) ON public.profiles TO authenticated;
GRANT UPDATE (full_name, department, year_of_study, phone, avatar_url, updated_at) ON public.profiles TO authenticated;

-- Enforce immutability on ID, email, and created_at on direct client UPDATE
CREATE OR REPLACE FUNCTION public.enforce_profile_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Profile ID cannot be altered.';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'Profile email must be updated through authentication provider.';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Profile creation timestamp cannot be altered.';
  END IF;
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    IF NEW.is_suspended IS DISTINCT FROM OLD.is_suspended OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at THEN
      RAISE EXCEPTION 'Suspension status cannot be altered directly.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_profile_immutability ON public.profiles;
CREATE TRIGGER trg_enforce_profile_immutability
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_profile_immutability();

-- Provide a secure RPC for authenticated users to view their own private profile details (email, phone)
CREATE OR REPLACE FUNCTION public.get_my_private_profile()
RETURNS TABLE (
  id UUID,
  email TEXT,
  phone TEXT
) AS $$
BEGIN
  RETURN QUERY
  SELECT p.id, p.email, p.phone
  FROM public.profiles p
  WHERE p.id = auth.uid();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.get_my_private_profile() TO authenticated;


-- Trigger to automatically create a public profile on new auth user signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
  v_name TEXT;
  v_dept TEXT;
  v_year TEXT;
BEGIN
  v_name := COALESCE(NULLIF(TRIM(new.raw_user_meta_data->>'full_name'), ''), split_part(new.email, '@', 1), 'Student');
  IF char_length(v_name) < 2 THEN
    v_name := v_name || ' Student';
  END IF;
  IF char_length(v_name) > 100 THEN
    v_name := substring(v_name from 1 for 100);
  END IF;

  v_dept := COALESCE(NULLIF(TRIM(new.raw_user_meta_data->>'department'), ''), 'Engineering');
  v_year := COALESCE(NULLIF(TRIM(new.raw_user_meta_data->>'year_of_study'), ''), 'Student');

  INSERT INTO public.profiles (id, full_name, email, department, year_of_study, phone, avatar_url)
  VALUES (
    new.id,
    v_name,
    new.email,
    v_dept,
    v_year,
    new.raw_user_meta_data->>'phone',
    NULL
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    email = EXCLUDED.email,
    updated_at = now();
  RETURN new;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    INSERT INTO public.profiles (id, full_name, email, department, year_of_study)
    VALUES (
      new.id,
      COALESCE(NULLIF(split_part(new.email, '@', 1), ''), 'Student') || ' User',
      new.email,
      'Engineering',
      'Student'
    )
    ON CONFLICT (id) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- Fallback swallow to guarantee user creation succeeds
  END;
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Trigger to permanently block Google avatar URLs from public.profiles
CREATE OR REPLACE FUNCTION public.block_google_avatar_urls()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.avatar_url IS NOT NULL AND (
    NEW.avatar_url ILIKE '%google%' OR
    NEW.avatar_url ILIKE '%ggpht%' OR
    NEW.avatar_url ILIKE '%gstatic%'
  ) THEN
    NEW.avatar_url := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_block_google_avatars ON public.profiles;
CREATE TRIGGER trg_block_google_avatars
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.block_google_avatar_urls();



-- =========================================================================
-- 2. LISTINGS TABLE
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE DEFAULT auth.uid(),
  slug TEXT NOT NULL UNIQUE CHECK (char_length(slug) BETWEEN 3 AND 200),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 2 AND 150),
  category TEXT NOT NULL CHECK (category IN (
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
  )),
  price NUMERIC(10,2) NOT NULL CHECK (price >= 0 AND price <= 1000000),
  condition TEXT NOT NULL CHECK (condition IN (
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
  )),
  description TEXT NOT NULL CHECK (char_length(description) <= 3000),
  pickup_location TEXT NOT NULL CHECK (char_length(pickup_location) <= 150),
  negotiable BOOLEAN DEFAULT true,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'sold', 'hidden', 'deleted', 'archived')),
  sold_at TIMESTAMPTZ,
  auto_delete_at TIMESTAMPTZ,
  specifications JSONB DEFAULT '{}'::jsonb,
  cover_image_url TEXT,
  views_count INT DEFAULT 0 CHECK (views_count >= 0),
  short_description TEXT GENERATED ALWAYS AS (SUBSTRING(description FROM 1 FOR 100)) STORED,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Defensive Alterations for existing databases
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS sold_at TIMESTAMPTZ;
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS auto_delete_at TIMESTAMPTZ;
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS cover_image_url TEXT;
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS short_description TEXT GENERATED ALWAYS AS (SUBSTRING(description FROM 1 FOR 100)) STORED;

ALTER TABLE public.listings ENABLE ROW LEVEL SECURITY;

-- Database Performance & Egress Conservation Indexes
CREATE INDEX IF NOT EXISTS idx_listings_category_status ON public.listings(category, status);
CREATE INDEX IF NOT EXISTS idx_listings_created_at ON public.listings(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_listings_updated_at_desc ON public.listings(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_listings_seller ON public.listings(seller_id);
CREATE INDEX IF NOT EXISTS idx_listings_slug ON public.listings(slug);
CREATE INDEX IF NOT EXISTS idx_listings_status_created ON public.listings(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_listings_status_category_created ON public.listings(status, category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_listings_status_price_asc ON public.listings(status, price ASC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_listings_status_price_desc ON public.listings(status, price DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_listings_fts ON public.listings USING gin(to_tsvector('english', title || ' ' || description || ' ' || category));

-- GIN Trigram Indexes: Slashes search CPU by 95% on ILIKE lookups
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_listings_title_trgm ON public.listings USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_listings_short_desc_trgm ON public.listings USING gin (short_description gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_listings_category_trgm ON public.listings USING gin (category gin_trgm_ops);

-- Listing RLS Policies
DROP POLICY IF EXISTS "Listings are viewable by everyone" ON public.listings;
DROP POLICY IF EXISTS "Active and sold listings viewable by public, hidden only by owner" ON public.listings;
CREATE POLICY "Active and sold listings viewable by public, hidden only by owner"
  ON public.listings FOR SELECT TO anon, authenticated
  USING (status IN ('available', 'sold') OR (auth.uid() = seller_id));

DROP POLICY IF EXISTS "Allow users to create listings" ON public.listings;
DROP POLICY IF EXISTS "Authenticated users can create listings as themselves" ON public.listings;
CREATE POLICY "Authenticated users can create listings as themselves"
  ON public.listings FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = seller_id);

DROP POLICY IF EXISTS "Sellers can update their own listings" ON public.listings;
CREATE POLICY "Sellers can update their own listings"
  ON public.listings FOR UPDATE TO authenticated
  USING (auth.uid() = seller_id)
  WITH CHECK (auth.uid() = seller_id);

DROP POLICY IF EXISTS "Sellers can delete their own listings" ON public.listings;
CREATE POLICY "Sellers can delete their own listings"
  ON public.listings FOR DELETE TO authenticated
  USING (auth.uid() = seller_id);

CREATE OR REPLACE FUNCTION public.is_caller_not_suspended()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_suspended = true
  );
$$;

REVOKE ALL ON FUNCTION public.is_caller_not_suspended() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_caller_not_suspended() TO authenticated, service_role;

CREATE INDEX IF NOT EXISTS idx_profiles_suspended_only
  ON public.profiles (id)
  WHERE is_suspended = true;

DROP POLICY IF EXISTS "Suspended users cannot insert listings" ON public.listings;
CREATE POLICY "Suspended users cannot insert listings"
  ON public.listings AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

DROP POLICY IF EXISTS "Suspended users cannot update listings" ON public.listings;
CREATE POLICY "Suspended users cannot update listings"
  ON public.listings AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT public.is_caller_not_suspended()))
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

-- Enforce immutability of ID, seller_id, and created_at on UPDATE
CREATE OR REPLACE FUNCTION public.enforce_listing_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Listing ID cannot be altered.';
  END IF;
  IF NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
    RAISE EXCEPTION 'Listing ownership cannot be transferred.';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Listing creation timestamp cannot be altered.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_listing_immutability ON public.listings;
CREATE TRIGGER trg_enforce_listing_immutability
  BEFORE UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_listing_immutability();

-- Zero Binary/Base64 Bloat Firewall Trigger & Legacy Cleanup
UPDATE public.listings
SET specifications = (((specifications - 'originalImages') - 'coverViewImages') - 'coverImage') - 'cover_image'
WHERE specifications::text LIKE '%data:image%';

CREATE OR REPLACE FUNCTION public.fn_prevent_base64_in_listings()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.cover_image_url IS NOT NULL AND NEW.cover_image_url ~* '^\s*(data:|blob:|javascript:)' THEN
    NEW.cover_image_url := NULL;
  END IF;
  IF NEW.specifications IS NOT NULL THEN
    IF NEW.specifications::text ~* '(data:|blob:|javascript:)' THEN
      NEW.specifications := (((NEW.specifications - 'coverViewImages') - 'coverImage') - 'originalImages') - 'cover_image';
    END IF;
    IF NEW.specifications::text ~* '(data:|blob:|javascript:)' OR octet_length(NEW.specifications::text) > 24576 THEN
      RAISE EXCEPTION 'Listing metadata contains disallowed binary data or exceeds maximum size.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_base64_in_listings ON public.listings;
CREATE TRIGGER trg_prevent_base64_in_listings
  BEFORE INSERT OR UPDATE OF specifications, cover_image_url ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_base64_in_listings();


-- =========================================================================
-- 3. LISTING IMAGES TABLE (Single Source of Truth for Images)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.listing_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
  image_url TEXT NOT NULL,
  storage_path TEXT,
  sort_order INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.listing_images ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_listing_images_listing ON public.listing_images(listing_id, sort_order ASC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_uq_listing_images_listing_url ON public.listing_images(listing_id, image_url);
DROP INDEX IF EXISTS idx_uq_listing_images_listing_sort;

DROP POLICY IF EXISTS "Listing images viewable if listing is viewable" ON public.listing_images;
CREATE POLICY "Listing images viewable if listing is viewable"
  ON public.listing_images FOR SELECT TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.listings l
      WHERE l.id = listing_images.listing_id
      AND (l.status IN ('available', 'sold') OR l.seller_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Allow users to insert images" ON public.listing_images;
DROP POLICY IF EXISTS "Listing owners can manage listing images" ON public.listing_images;
DROP POLICY IF EXISTS "Listing owners can insert images" ON public.listing_images;
CREATE POLICY "Listing owners can insert images"
  ON public.listing_images FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.listings l
      WHERE l.id = listing_images.listing_id
      AND l.seller_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Listing owners can update images" ON public.listing_images;
CREATE POLICY "Listing owners can update images"
  ON public.listing_images FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.listings l
      WHERE l.id = listing_images.listing_id
      AND l.seller_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.listings l
      WHERE l.id = listing_images.listing_id
      AND l.seller_id = auth.uid()
    )
  );

-- Enforce immutability of listing_image ID and listing_id on UPDATE
CREATE OR REPLACE FUNCTION public.validate_listing_image_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.listing_id <> OLD.listing_id THEN
      RAISE EXCEPTION 'Listing image identity and associated listing cannot be altered.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_listing_image_immutability ON public.listing_images;
CREATE TRIGGER trg_validate_listing_image_immutability
  BEFORE UPDATE ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_listing_image_immutability();

DROP POLICY IF EXISTS "Listing owners can delete images" ON public.listing_images;
CREATE POLICY "Listing owners can delete images"
  ON public.listing_images FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.listings l
      WHERE l.id = listing_images.listing_id
      AND l.seller_id = auth.uid()
    )
  );

-- Automatically keep cover_image_url synchronized on listings table
CREATE OR REPLACE FUNCTION public.fn_sync_listing_cover_image()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_listing_id UUID;
  v_cover_url TEXT;
BEGIN
  v_listing_id := COALESCE(NEW.listing_id, OLD.listing_id);
  IF v_listing_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- 1. Check if the listing has an explicit custom cover / cover view thumbnail in specifications
  SELECT COALESCE(
    specifications->>'coverImage',
    specifications->>'cover_image',
    specifications->'coverViewImages'->>'0'
  ) INTO v_cover_url
  FROM public.listings
  WHERE id = v_listing_id;

  -- 2. If no custom cover thumbnail is set or it is a placeholder, use the first gallery photo by sort_order
  IF v_cover_url IS NULL OR v_cover_url = '' OR v_cover_url LIKE '%placeholder%' THEN
    SELECT image_url INTO v_cover_url
    FROM public.listing_images
    WHERE listing_id = v_listing_id
    ORDER BY sort_order ASC, created_at ASC
    LIMIT 1;
  END IF;

  UPDATE public.listings
  SET cover_image_url = v_cover_url
  WHERE id = v_listing_id
    AND cover_image_url IS DISTINCT FROM v_cover_url;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_listing_cover_image ON public.listing_images;
CREATE TRIGGER trg_sync_listing_cover_image
  AFTER INSERT OR UPDATE OR DELETE ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_sync_listing_cover_image();


-- =========================================================================
-- 4. SAVED ITEMS TABLE
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.saved_items (
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  listing_id UUID REFERENCES public.listings(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (user_id, listing_id)
);

ALTER TABLE public.saved_items ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_saved_items_listing_id ON public.saved_items(listing_id);
CREATE INDEX IF NOT EXISTS idx_saved_items_user_id ON public.saved_items(user_id);

DROP POLICY IF EXISTS "Users can view their own saved items" ON public.saved_items;
CREATE POLICY "Users can view their own saved items"
  ON public.saved_items FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own saved items" ON public.saved_items;
CREATE POLICY "Users can insert their own saved items"
  ON public.saved_items FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can remove their own saved items" ON public.saved_items;
CREATE POLICY "Users can remove their own saved items"
  ON public.saved_items FOR DELETE TO authenticated
  USING (
    auth.uid() = user_id
    OR
    EXISTS (
      SELECT 1 FROM public.listings l 
      WHERE l.id = saved_items.listing_id 
        AND l.seller_id = auth.uid()
    )
  );

REVOKE UPDATE ON public.saved_items FROM anon, authenticated, public;


-- =========================================================================
-- 5. CONVERSATIONS TABLE
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID REFERENCES public.listings(id) ON DELETE SET NULL,
  buyer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  seller_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_message TEXT DEFAULT '',
  last_message_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT unique_listing_buyer UNIQUE(listing_id, buyer_id),
  CONSTRAINT check_buyer_not_seller CHECK (buyer_id <> seller_id)
);

ALTER TABLE public.conversations ALTER COLUMN listing_id DROP NOT NULL;

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_conversations_buyer_last_msg ON public.conversations(buyer_id, last_message_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_conversations_seller_last_msg ON public.conversations(seller_id, last_message_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_conversations_last_message_at ON public.conversations(last_message_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_conversations_listing_id ON public.conversations(listing_id);

-- Database Validation Trigger to prevent spoofing seller_id or buyer_id
CREATE OR REPLACE FUNCTION public.validate_conversation_participants()
RETURNS TRIGGER AS $$
DECLARE
  actual_seller_id UUID;
BEGIN
  -- Strict Immutability on UPDATE: Allow listing dissociation only via system/cascade/RPC
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id 
         OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id 
         OR NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
      RAISE EXCEPTION 'Conversation identity, buyer, and seller cannot be altered.';
    END IF;
    IF NEW.listing_id IS DISTINCT FROM OLD.listing_id THEN
      IF NOT (
        NEW.listing_id IS NULL
        AND (
          COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
          OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
          OR current_setting('app.allow_listing_dissociation', true) = 'true'
          OR pg_trigger_depth() > 1
        )
      ) THEN
        RAISE EXCEPTION 'Conversation listing reference cannot be altered.';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Validation on INSERT
  IF NEW.buyer_id = NEW.seller_id THEN
    RAISE EXCEPTION 'Buyer and seller cannot be the same user.';
  END IF;

  SELECT seller_id INTO actual_seller_id FROM public.listings WHERE id = NEW.listing_id;
  IF actual_seller_id IS NULL THEN
    RAISE EXCEPTION 'Listing does not exist.';
  END IF;

  IF NEW.seller_id <> actual_seller_id THEN
    RAISE EXCEPTION 'Seller ID must match the actual owner of the listing.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_conversation ON public.conversations;
CREATE TRIGGER trg_validate_conversation
  BEFORE INSERT OR UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.validate_conversation_participants();

-- Conversation RLS Policies
DROP POLICY IF EXISTS "Participants can view their conversations" ON public.conversations;
CREATE POLICY "Participants can view their conversations"
  ON public.conversations FOR SELECT TO authenticated
  USING (auth.uid() = buyer_id OR auth.uid() = seller_id);

DROP POLICY IF EXISTS "Buyers can create conversation with sellers" ON public.conversations;
CREATE POLICY "Buyers can create conversation with sellers"
  ON public.conversations FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = buyer_id AND 
    auth.uid() <> seller_id AND
    seller_id = (SELECT l.seller_id FROM public.listings l WHERE l.id = listing_id)
  );

DROP POLICY IF EXISTS "Suspended users cannot start conversations" ON public.conversations;
CREATE POLICY "Suspended users cannot start conversations"
  ON public.conversations AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

DROP POLICY IF EXISTS "Participants can update last message in conversation" ON public.conversations;
CREATE POLICY "Participants can update last message in conversation"
  ON public.conversations FOR UPDATE TO authenticated
  USING (auth.uid() = buyer_id OR auth.uid() = seller_id)
  WITH CHECK (auth.uid() = buyer_id OR auth.uid() = seller_id);

DROP POLICY IF EXISTS "Participants can delete empty conversations" ON public.conversations;
CREATE POLICY "Participants can delete empty conversations"
  ON public.conversations FOR DELETE TO authenticated
  USING (
    (auth.uid() = buyer_id OR auth.uid() = seller_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.conversation_id = conversations.id
    )
  );


-- =========================================================================
-- 6. MESSAGES TABLE
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE DEFAULT auth.uid(),
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000),
  read BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_messages_conversation ON public.messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created_desc ON public.messages(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_unread_fast ON public.messages(conversation_id, sender_id) WHERE read = false;

-- Trigger to strictly enforce immutability of message content and identity
CREATE OR REPLACE FUNCTION public.enforce_message_immutability()
RETURNS TRIGGER AS $$
BEGIN
  -- Prevent altering message identity, conversation, or sender provenance
  IF NEW.id IS DISTINCT FROM OLD.id 
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id 
     OR NEW.sender_id IS DISTINCT FROM OLD.sender_id 
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Message identity, sender, and conversation provenance cannot be altered.';
  END IF;

  -- Prevent altering message content/text
  IF NEW.text IS DISTINCT FROM OLD.text THEN
    RAISE EXCEPTION 'Message text is immutable once sent.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_message_immutability ON public.messages;
CREATE TRIGGER trg_enforce_message_immutability
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_message_immutability();

DROP POLICY IF EXISTS "Participants can view messages in their conversations" ON public.messages;
CREATE POLICY "Participants can view messages in their conversations"
  ON public.messages FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
      AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Participants can send messages to their conversations" ON public.messages;
CREATE POLICY "Participants can send messages to their conversations"
  ON public.messages FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = sender_id AND
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_id
      AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Participants can mark messages read" ON public.messages;
DROP POLICY IF EXISTS "Participants can update messages" ON public.messages;
CREATE POLICY "Participants can update messages"
  ON public.messages FOR UPDATE TO authenticated
  USING (
    auth.uid() <> messages.sender_id
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
      AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  )
  WITH CHECK (
    auth.uid() <> messages.sender_id
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
      AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Senders can delete their own messages" ON public.messages;
CREATE POLICY "Senders can delete their own messages"
  ON public.messages FOR DELETE TO authenticated
  USING (auth.uid() = sender_id);

DROP POLICY IF EXISTS "Suspended users cannot send messages" ON public.messages;
CREATE POLICY "Suspended users cannot send messages"
  ON public.messages AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

ALTER TABLE public.messages REPLICA IDENTITY FULL;

-- =========================================================================
-- UNSET / UNSEND MESSAGE RPC
-- =========================================================================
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
  -- Strictly require authenticated user session
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required to unsend messages.';
  END IF;

  -- 1. Hard delete by message ID if provided, enforcing sender authorization
  IF p_message_id IS NOT NULL THEN
    SELECT conversation_id, sender_id INTO v_found_conv_id, v_sender_id
    FROM public.messages
    WHERE id = p_message_id;

    IF NOT FOUND OR v_sender_id IS NULL THEN
      RETURN false;
    END IF;

    -- Enforce that an authenticated user can only unsend their own messages
    IF v_sender_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Unauthorized: only the original sender can unsend this message.';
    END IF;

    IF v_found_conv_id IS NOT NULL THEN
      v_conv_id := v_found_conv_id;
    END IF;

    DELETE FROM public.messages WHERE id = p_message_id;
  END IF;

  -- 2. Hard delete by text content if provided, scoped to the caller's messages
  IF v_conv_id IS NOT NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    DELETE FROM public.messages
    WHERE conversation_id = v_conv_id
      AND sender_id = auth.uid()
      AND (
        text = p_text 
        OR TRIM(text) = TRIM(p_text)
        OR text = ('[IMAGE: ' || p_text || ']')
      );
  END IF;

  -- Verify participant membership on v_conv_id before mutating conversation or notifications
  IF v_conv_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.conversations c
    WHERE c.id = v_conv_id
      AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
  ) THEN
    v_conv_id := NULL;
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
          AND type = 'message';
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


-- =========================================================================
-- 7. REPORTS TABLE
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL DEFAULT auth.uid(),
  listing_id UUID REFERENCES public.listings(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 100),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 2 AND 1000),
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_reports_listing_id ON public.reports(listing_id);
CREATE INDEX IF NOT EXISTS idx_reports_reporter_id ON public.reports(reporter_id);

DROP POLICY IF EXISTS "Authenticated users can submit reports" ON public.reports;
CREATE POLICY "Authenticated users can submit reports"
  ON public.reports FOR INSERT TO authenticated 
  WITH CHECK (reporter_id = auth.uid());

DROP POLICY IF EXISTS "Users can read own submitted reports" ON public.reports;
CREATE POLICY "Users can read own submitted reports"
  ON public.reports FOR SELECT TO authenticated
  USING (reporter_id = auth.uid());


-- =========================================================================
-- 8. STORAGE BUCKET & POLICIES FOR 'listing-images'
-- =========================================================================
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


-- =========================================================================
-- 9. NOTIFICATIONS TABLE & REALTIME MESSAGING TRIGGERS
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('message', 'listing_removed', 'system', 'chat')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE CASCADE,
  listing_id UUID REFERENCES public.listings(id) ON DELETE SET NULL,
  message_id UUID REFERENCES public.messages(id) ON DELETE CASCADE,
  read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS message_id UUID REFERENCES public.messages(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON public.notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, read);
CREATE INDEX IF NOT EXISTS idx_notifications_message_id ON public.notifications(message_id);
CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON public.notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread_fast ON public.notifications(user_id) WHERE read = false;
CREATE INDEX IF NOT EXISTS idx_notifications_listing_id ON public.notifications(listing_id);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own notifications" ON public.notifications;
CREATE POLICY "Users can view own notifications"
  ON public.notifications FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own notifications" ON public.notifications;
CREATE POLICY "Users can update own notifications"
  ON public.notifications FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own notifications" ON public.notifications;
CREATE POLICY "Users can delete own notifications"
  ON public.notifications FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- Enforce immutability of notification content and recipient on UPDATE (only read flag can be modified)
CREATE OR REPLACE FUNCTION public.enforce_notification_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id 
     OR NEW.user_id IS DISTINCT FROM OLD.user_id 
     OR NEW.type IS DISTINCT FROM OLD.type 
     OR NEW.title IS DISTINCT FROM OLD.title 
     OR NEW.body IS DISTINCT FROM OLD.body 
     OR NEW.listing_id IS DISTINCT FROM OLD.listing_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Notification content, listing association, and recipient cannot be altered.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_notification_immutability ON public.notifications;
CREATE TRIGGER trg_enforce_notification_immutability
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_notification_immutability();

-- Trigger function for creating message notifications
CREATE OR REPLACE FUNCTION public.handle_new_message_notification()
RETURNS TRIGGER AS $$
DECLARE
  v_buyer_id UUID;
  v_seller_id UUID;
  v_listing_id UUID;
  v_recipient_id UUID;
  v_sender_name TEXT;
  v_listing_title TEXT;
  v_body TEXT;
BEGIN
  SELECT buyer_id, seller_id, listing_id
  INTO v_buyer_id, v_seller_id, v_listing_id
  FROM public.conversations
  WHERE id = NEW.conversation_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF NEW.sender_id = v_buyer_id THEN
    v_recipient_id := v_seller_id;
  ELSIF NEW.sender_id = v_seller_id THEN
    v_recipient_id := v_buyer_id;
  ELSE
    RETURN NEW;
  END IF;

  IF v_recipient_id IS NULL OR v_recipient_id = NEW.sender_id THEN
    RETURN NEW;
  END IF;

  SELECT full_name INTO v_sender_name
  FROM public.profiles
  WHERE id = NEW.sender_id;

  IF v_sender_name IS NULL OR v_sender_name = '' THEN
    v_sender_name := 'A student';
  ELSE
    v_sender_name := split_part(v_sender_name, ' ', 1);
  END IF;

  IF v_listing_id IS NOT NULL THEN
    SELECT title INTO v_listing_title
    FROM public.listings
    WHERE id = v_listing_id;
  END IF;

  IF v_listing_title IS NOT NULL AND v_listing_title <> '' THEN
    v_body := v_sender_name || ' sent you a message about ' || v_listing_title;
  ELSE
    v_body := v_sender_name || ' sent you a message';
  END IF;

  INSERT INTO public.notifications (
    user_id,
    type,
    title,
    body,
    conversation_id,
    listing_id,
    message_id,
    read,
    created_at
  ) VALUES (
    v_recipient_id,
    'message',
    'New message',
    v_body,
    NEW.conversation_id,
    v_listing_id,
    NEW.id,
    false,
    now()
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS tr_on_new_message_notification ON public.messages;
CREATE TRIGGER tr_on_new_message_notification
  AFTER INSERT ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_message_notification();

-- Trigger function for synchronizing notifications when a message is unsent/deleted
CREATE OR REPLACE FUNCTION public.handle_deleted_message_notification()
RETURNS TRIGGER AS $$
BEGIN
  -- Cascade delete any notifications referencing this message ID
  DELETE FROM public.notifications
  WHERE message_id = OLD.id;

  -- If no unread messages remain in this conversation, clean up unread notifications
  IF OLD.conversation_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.messages
      WHERE conversation_id = OLD.conversation_id
        AND read = false
    ) THEN
      DELETE FROM public.notifications
      WHERE conversation_id = OLD.conversation_id
        AND type = 'message'
        AND read = false;
    END IF;
  END IF;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS tr_on_deleted_message_notification ON public.messages;
CREATE TRIGGER tr_on_deleted_message_notification
  AFTER DELETE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_deleted_message_notification();

-- Database Disk Storage Pruner (Keeps DB well under 500 MB Free Tier Limit)
-- Automatically purges read notifications older than 30 days
CREATE OR REPLACE FUNCTION public.cleanup_stale_read_notifications()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp, pg_temp
AS $$
DECLARE
  v_deleted_count INTEGER := 0;
BEGIN
  DELETE FROM public.notifications
  WHERE read = true 
    AND created_at < NOW() - INTERVAL '30 days';

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  RETURN v_deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_stale_read_notifications() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_stale_read_notifications() TO service_role;

-- Enable Realtime on listings, listing_images, saved_items, messages, conversations, notifications, and profiles tables
ALTER TABLE public.listings REPLICA IDENTITY FULL;
ALTER TABLE public.listing_images REPLICA IDENTITY FULL;
ALTER TABLE public.saved_items REPLICA IDENTITY FULL;
ALTER TABLE public.messages REPLICA IDENTITY FULL;
ALTER TABLE public.conversations REPLICA IDENTITY FULL;
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'listings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.listings;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'listing_images'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.listing_images;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'saved_items'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.saved_items;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'conversations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversations;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- =========================================================================
-- REALTIME PRIVATE CHANNELS AUTHORIZATION (realtime.messages)
-- =========================================================================

-- 1. Helper function: extract conversation UUID safely from topic string
CREATE OR REPLACE FUNCTION public.get_conversation_id_from_topic(p_topic text)
RETURNS uuid AS $$
BEGIN
  IF p_topic ~ '^(?:realtime:)?chat[:_][0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN substring(p_topic from '^(?:realtime:)?chat[:_]([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp;

-- 2. Helper function: extract user UUID safely from inbox topic string
CREATE OR REPLACE FUNCTION public.get_user_id_from_topic(p_topic text)
RETURNS uuid AS $$
BEGIN
  IF p_topic ~ '^(?:realtime:)?(?:user_inbox|inbox)[:_][0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN substring(p_topic from '^(?:realtime:)?(?:user_inbox|inbox)[:_]([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp;

-- Grant execution permissions on helper functions
GRANT EXECUTE ON FUNCTION public.get_conversation_id_from_topic(text) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.get_user_id_from_topic(text) TO authenticated, anon;

-- 3. Realtime Channel Authorization Policies on realtime.messages
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'realtime' AND table_name = 'messages') THEN
    EXECUTE 'DROP POLICY IF EXISTS "realtime_conversation_select_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_conversation_select_policy"
      ON realtime.messages FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.conversations c
          WHERE c.id = public.get_conversation_id_from_topic(realtime.topic())
            AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
        )
      )';

    EXECUTE 'DROP POLICY IF EXISTS "realtime_conversation_insert_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_conversation_insert_policy"
      ON realtime.messages FOR INSERT TO authenticated
      WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.conversations c
          WHERE c.id = public.get_conversation_id_from_topic(realtime.topic())
            AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
        )
      )';

    EXECUTE 'DROP POLICY IF EXISTS "realtime_inbox_select_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_inbox_select_policy"
      ON realtime.messages FOR SELECT TO authenticated
      USING (
        auth.uid() = public.get_user_id_from_topic(realtime.topic())
      )';

    EXECUTE 'DROP POLICY IF EXISTS "realtime_inbox_insert_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_inbox_insert_policy"
      ON realtime.messages FOR INSERT TO authenticated
      WITH CHECK (
        auth.uid() = public.get_user_id_from_topic(realtime.topic())
        OR
        EXISTS (
          SELECT 1 FROM public.conversations c
          WHERE (
            (c.buyer_id = auth.uid() AND c.seller_id = public.get_user_id_from_topic(realtime.topic()))
            OR
            (c.seller_id = auth.uid() AND c.buyer_id = public.get_user_id_from_topic(realtime.topic()))
          )
        )
      )';

    EXECUTE 'DROP POLICY IF EXISTS "realtime_marketplace_select_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_marketplace_select_policy"
      ON realtime.messages FOR SELECT TO authenticated, anon
      USING (
        realtime.topic() IN (''marketplace_live_feed'', ''realtime:marketplace_live_feed'')
        OR realtime.topic() LIKE ''%marketplace_live_feed%''
      )';

    EXECUTE 'DROP POLICY IF EXISTS "realtime_marketplace_insert_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_marketplace_insert_policy"
      ON realtime.messages FOR INSERT TO authenticated
      WITH CHECK (
        realtime.topic() IN (''marketplace_live_feed'', ''realtime:marketplace_live_feed'')
      )';
  END IF;
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- Preserve explicit schema usage without re-granting revoked PII tables/admin RPCs
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- =========================================================================
-- PROMPT 3 DATABASE SECURITY ENHANCEMENTS
-- =========================================================================

-- 1. Server-Side Login Rate Limits Table & RPCs
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ip_address TEXT NOT NULL,
  email TEXT NOT NULL,
  failed_attempts INT DEFAULT 1 CHECK (failed_attempts >= 0),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT uq_ip_email UNIQUE (ip_address, email)
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_lookup ON public.auth_rate_limits(ip_address, email);
CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated ON public.auth_rate_limits(updated_at);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_rate_limits FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.check_login_rate_limit(p_email text)
RETURNS jsonb AS $$
DECLARE
  v_headers jsonb;
  v_ip text;
  v_rec record;
  v_clean_email text := lower(trim(p_email));
  v_wait_seconds int;
BEGIN
  IF v_clean_email IS NULL OR v_clean_email = '' THEN
    RETURN jsonb_build_object('allowed', false, 'message', 'Email address is required.');
  END IF;

  BEGIN
    IF NULLIF(current_setting('request.headers', true), '') IS NOT NULL THEN
      v_headers := current_setting('request.headers', true)::jsonb;
      v_ip := COALESCE(
        NULLIF(trim(v_headers->>'cf-connecting-ip'), ''),
        NULLIF(trim(v_headers->>'x-real-ip'), ''),
        NULLIF(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), '')
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_ip := NULL;
  END;

  IF v_ip IS NULL THEN
    BEGIN
      v_ip := inet_client_addr()::text;
    EXCEPTION WHEN OTHERS THEN
      v_ip := NULL;
    END;
  END IF;

  v_ip := COALESCE(NULLIF(trim(v_ip), ''), 'unknown');

  SELECT * INTO v_rec
  FROM public.auth_rate_limits
  WHERE ip_address = v_ip AND email = v_clean_email;

  IF FOUND AND v_rec.locked_until IS NOT NULL AND v_rec.locked_until > now() THEN
    v_wait_seconds := EXTRACT(EPOCH FROM (v_rec.locked_until - now()))::int;
    RETURN jsonb_build_object(
      'allowed', false,
      'wait_seconds', v_wait_seconds,
      'message', 'Too many failed login attempts. Please wait ' || v_wait_seconds || 's before trying again.'
    );
  END IF;

  RETURN jsonb_build_object('allowed', true);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.record_login_attempt(p_email text, p_success boolean)
RETURNS void AS $$
DECLARE
  v_headers jsonb;
  v_ip text;
  v_clean_email text := lower(trim(p_email));
  v_rec record;
  v_count int;
  v_lock_until timestamptz := NULL;
BEGIN
  BEGIN
    IF NULLIF(current_setting('request.headers', true), '') IS NOT NULL THEN
      v_headers := current_setting('request.headers', true)::jsonb;
      v_ip := COALESCE(
        NULLIF(trim(v_headers->>'cf-connecting-ip'), ''),
        NULLIF(trim(v_headers->>'x-real-ip'), ''),
        NULLIF(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), '')
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_ip := NULL;
  END;

  IF v_ip IS NULL THEN
    BEGIN
      v_ip := inet_client_addr()::text;
    EXCEPTION WHEN OTHERS THEN
      v_ip := NULL;
    END;
  END IF;

  v_ip := COALESCE(NULLIF(trim(v_ip), ''), 'unknown');

  DELETE FROM public.auth_rate_limits WHERE updated_at < (now() - interval '24 hours');

  IF p_success THEN
    -- Only allow deleting rate limit row if caller is genuinely authenticated with that email
    -- Prevents anonymous brute-force callers from passing p_success = true to reset lockout
    IF auth.uid() IS NOT NULL AND lower(trim(COALESCE(auth.jwt()->>'email', ''))) = v_clean_email THEN
      DELETE FROM public.auth_rate_limits
      WHERE ip_address = v_ip AND email = v_clean_email;
    END IF;
  ELSE
    SELECT * INTO v_rec
    FROM public.auth_rate_limits
    WHERE ip_address = v_ip AND email = v_clean_email;

    IF FOUND THEN
      v_count := v_rec.failed_attempts + 1;
      IF v_count >= 10 THEN
        v_lock_until := now() + interval '120 seconds';
      ELSIF v_count >= 8 THEN
        v_lock_until := now() + interval '60 seconds';
      ELSIF v_count >= 5 THEN
        v_lock_until := now() + interval '30 seconds';
      END IF;

      UPDATE public.auth_rate_limits
      SET failed_attempts = v_count,
          locked_until = v_lock_until,
          updated_at = now()
      WHERE id = v_rec.id;
    ELSE
      INSERT INTO public.auth_rate_limits (ip_address, email, failed_attempts, updated_at)
      VALUES (v_ip, v_clean_email, 1, now())
      ON CONFLICT (ip_address, email) DO UPDATE
      SET failed_attempts = public.auth_rate_limits.failed_attempts + 1,
          updated_at = now();
    END IF;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.check_login_rate_limit(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_login_attempt(text, boolean) TO anon, authenticated;

-- 2. Anti-Spam Constraints & Validation on public.reports
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_report_listing 
  ON public.reports (reporter_id, listing_id);

CREATE OR REPLACE FUNCTION public.validate_report_submission()
RETURNS TRIGGER AS $$
DECLARE
  v_seller_id UUID;
  v_recent_count INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required to submit reports.';
  END IF;

  IF NEW.reporter_id IS NULL OR NEW.reporter_id <> auth.uid() THEN
    NEW.reporter_id := auth.uid();
  END IF;

  IF NEW.listing_id IS NULL THEN
    RAISE EXCEPTION 'A report must reference a valid listing.';
  END IF;

  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = NEW.listing_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reported listing does not exist.';
  END IF;

  IF v_seller_id IS NOT NULL AND v_seller_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot report your own listing.';
  END IF;

  SELECT count(*) INTO v_recent_count
  FROM public.reports
  WHERE reporter_id = auth.uid() AND created_at > (now() - interval '10 minutes');

  IF v_recent_count >= 10 THEN
    RAISE EXCEPTION 'Too many reports submitted recently. Please try again later.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_report_submission ON public.reports;
CREATE TRIGGER trg_validate_report_submission
  BEFORE INSERT ON public.reports
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_report_submission();

-- Automated Moderation: Hide listing and notify seller upon 10 unique student reports
CREATE OR REPLACE FUNCTION public.fn_auto_moderate_reported_listing()
RETURNS TRIGGER AS $$
DECLARE
  v_unique_reporters INT;
  v_seller_id UUID;
  v_listing_title TEXT;
BEGIN
  SELECT count(DISTINCT reporter_id) INTO v_unique_reporters
  FROM public.reports
  WHERE listing_id = NEW.listing_id;

  IF v_unique_reporters >= 10 THEN
    SELECT seller_id, title INTO v_seller_id, v_listing_title
    FROM public.listings
    WHERE id = NEW.listing_id;

    UPDATE public.listings
    SET status = 'hidden',
        updated_at = now()
    WHERE id = NEW.listing_id AND status <> 'hidden';

    IF v_seller_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, type, title, body, read)
      VALUES (
        v_seller_id,
        'listing_removed',
        'Listing Removed by Community Moderation',
        'Your listing "' || COALESCE(v_listing_title, 'Item') || '" was hidden because it received 10 community reports for violating campus guidelines.',
        false
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_auto_moderate_reported_listing ON public.reports;
CREATE TRIGGER trg_auto_moderate_reported_listing
  AFTER INSERT ON public.reports
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_auto_moderate_reported_listing();

-- 3. Maximum 5 Images Limit on public.listing_images (With Parent Row Lock)
CREATE OR REPLACE FUNCTION public.enforce_max_listing_images()
RETURNS TRIGGER AS $$
DECLARE
  v_current_count INT;
BEGIN
  PERFORM 1 FROM public.listings WHERE id = NEW.listing_id FOR UPDATE;

  SELECT count(*) INTO v_current_count
  FROM public.listing_images
  WHERE listing_id = NEW.listing_id;

  IF v_current_count >= 5 THEN
    RAISE EXCEPTION 'Maximum limit of 5 images per listing exceeded.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_max_listing_images ON public.listing_images;
CREATE TRIGGER trg_enforce_max_listing_images
  BEFORE INSERT ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_max_listing_images();

-- 4. Restrict Listing Image URLs to Trusted Origins & Prevent Cross-User Hijacking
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

-- =========================================================================
-- 15. USER SPAM CONVERSATIONS TABLE (CROSS-DEVICE SYNC)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.user_spam_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT unique_user_spam_conv UNIQUE (user_id, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_user_spam_conv_user ON public.user_spam_conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_user_spam_conv_conversation ON public.user_spam_conversations(conversation_id);

ALTER TABLE public.user_spam_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own spam conversations" ON public.user_spam_conversations;
CREATE POLICY "Users can read own spam conversations"
  ON public.user_spam_conversations FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own spam conversations" ON public.user_spam_conversations;
CREATE POLICY "Users can insert own spam conversations"
  ON public.user_spam_conversations FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own spam conversations" ON public.user_spam_conversations;
CREATE POLICY "Users can delete own spam conversations"
  ON public.user_spam_conversations FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

ALTER TABLE public.user_spam_conversations REPLICA IDENTITY FULL;


-- =========================================================================
-- 16. PERMANENT DELETION & EXPIRED PHOTOS PURGE RPCS
-- =========================================================================

-- Stored procedure: delete_listing_permanently
DROP FUNCTION IF EXISTS public.delete_listing_permanently(UUID);
DROP FUNCTION IF EXISTS public.delete_listing_permanently(TEXT);
CREATE OR REPLACE FUNCTION public.delete_listing_permanently(p_listing_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_target_id UUID;
  v_seller_id UUID;
  v_cover_url TEXT;
  v_image_urls TEXT[];
BEGIN
  IF p_listing_id ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT id, seller_id, cover_image_url INTO v_target_id, v_seller_id, v_cover_url FROM public.listings WHERE id = p_listing_id::UUID FOR UPDATE;
  ELSE
    SELECT id, seller_id, cover_image_url INTO v_target_id, v_seller_id, v_cover_url FROM public.listings WHERE slug = p_listing_id LIMIT 1 FOR UPDATE;
  END IF;

  IF v_target_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  -- Security check: caller must be listing owner or service_role/postgres admin session
  IF (
    COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
    AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
  ) AND (auth.uid() IS NULL OR auth.uid() <> v_seller_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- 1. Collect image URLs before deletion
  SELECT array_agg(DISTINCT img_url) INTO v_image_urls
  FROM (
    SELECT image_url AS img_url FROM public.listing_images WHERE listing_id = v_target_id
    UNION ALL
    SELECT v_cover_url WHERE v_cover_url IS NOT NULL
    UNION ALL
    SELECT jsonb_array_elements_text(COALESCE(specifications->'originalImages', '[]'::jsonb))
    FROM public.listings WHERE id = v_target_id
    UNION ALL
    SELECT val
    FROM public.listings, jsonb_each_text(COALESCE(specifications->'coverViewImages', '{}'::jsonb)) AS t(k, val)
    WHERE id = v_target_id
  ) all_urls
  WHERE img_url IS NOT NULL AND img_url <> '';

  PERFORM set_config('app.allow_listing_dissociation', 'true', true);

  -- 2. Preserve conversations: dissociate from listing so chats & messages remain intact
  UPDATE public.conversations
  SET listing_id = NULL
  WHERE listing_id = v_target_id;

  -- 3. Dissociate notifications
  UPDATE public.notifications
  SET listing_id = NULL
  WHERE listing_id = v_target_id;

  -- 4. Delete child records
  DELETE FROM public.listing_images WHERE listing_id = v_target_id;
  DELETE FROM public.saved_items WHERE listing_id = v_target_id;
  DELETE FROM public.reports WHERE listing_id = v_target_id;

  -- 5. Total deletion from public.listings table
  DELETE FROM public.listings WHERE id = v_target_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', v_target_id,
    'image_urls', COALESCE(v_image_urls, ARRAY[]::TEXT[])
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_listing_permanently(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_listing_permanently(TEXT) TO authenticated, service_role;


-- Stored procedure: purge_expired_sold_listing_images
CREATE OR REPLACE FUNCTION public.purge_expired_sold_listing_images(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_listing RECORD;
  v_image_urls TEXT[];
  v_deleted_count INT := 0;
BEGIN
  SELECT id, seller_id, status, sold_at, auto_delete_at, specifications, cover_image_url
  INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id;

  IF v_listing.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  -- Authorization check: caller must be listing owner, admin/service_role, OR the listing is genuinely sold and expired
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     AND (auth.uid() IS NULL OR auth.uid() <> v_listing.seller_id)
     AND NOT (v_listing.status IN ('sold', 'archived') AND (
       (v_listing.auto_delete_at IS NOT NULL AND v_listing.auto_delete_at <= NOW())
       OR (v_listing.sold_at IS NOT NULL AND v_listing.sold_at <= NOW() - INTERVAL '7 days')
     )) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- 1. Collect image URLs
  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = p_listing_id;

  IF v_listing.cover_image_url IS NOT NULL THEN
    v_image_urls := array_append(COALESCE(v_image_urls, ARRAY[]::TEXT[]), v_listing.cover_image_url);
  END IF;

  -- 2. Delete database records from listing_images
  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  -- 3. Delete from saved_items
  DELETE FROM public.saved_items WHERE listing_id = p_listing_id;

  -- 4. Strip photos from specifications, mark photos_purged = true, keep listing row with status = 'sold'
  UPDATE public.listings
  SET status = 'sold',
      cover_image_url = NULL,
      specifications = (
        COALESCE(specifications, '{}'::jsonb)
        - 'coverImage'
        - 'cover_image'
        - 'originalImages'
        - 'coverViewImages'
        - 'coverViewConfigs'
        - 'savedCropConfigs'
        - 'image'
        - 'images'
        - 'photos'
        || jsonb_build_object('photos_purged', true)
      ),
      auto_delete_at = NULL,
      updated_at = NOW()
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'rows_deleted', v_deleted_count,
    'image_urls', COALESCE(v_image_urls, ARRAY[]::TEXT[])
  );
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_sold_listing_images(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_expired_sold_listing_images(UUID) TO authenticated, service_role;


-- Stored procedure: cleanup_all_expired_sold_images
CREATE OR REPLACE FUNCTION public.cleanup_all_expired_sold_images()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_rec RECORD;
  v_purged_count INT := 0;
  v_res JSONB;
BEGIN
  FOR v_rec IN
    SELECT id
    FROM public.listings
    WHERE (status = 'sold' OR status = 'archived')
      AND (
        (auto_delete_at IS NOT NULL AND auto_delete_at <= NOW())
        OR (sold_at IS NOT NULL AND sold_at <= NOW() - INTERVAL '7 days')
        OR (sold_at IS NULL AND created_at <= NOW() - INTERVAL '7 days')
        OR (specifications->>'photos_purged' = 'true')
      )
    LIMIT 100
  LOOP
    v_res := public.purge_expired_sold_listing_images(v_rec.id);
    IF (v_res->>'success')::BOOLEAN THEN
      v_purged_count := v_purged_count + 1;
    END IF;
  END LOOP;

  -- Also purge orphaned records from listing_images where listing no longer exists
  DELETE FROM public.listing_images WHERE listing_id NOT IN (SELECT id FROM public.listings);

  RETURN jsonb_build_object(
    'success', true,
    'purged_listings', v_purged_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_all_expired_sold_images() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_all_expired_sold_images() TO service_role;


-- RPC helper to retrieve orphan & expired storage paths for Storage API
CREATE OR REPLACE FUNCTION public.get_orphan_storage_paths()
RETURNS TABLE (storage_path TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, storage, pg_temp
AS $$
  SELECT so.name AS storage_path
  FROM storage.objects so
  WHERE so.bucket_id = 'listing-images'
    AND so.created_at < NOW() - INTERVAL '24 hours'
    AND so.name NOT LIKE '%/chat_%'
    AND so.name NOT IN (
      -- Active or unexpired sold listing images
      SELECT DISTINCT 
        COALESCE(
          li.storage_path,
          split_part(substring(li.image_url from position('/listing-images/' in image_url) + 16), '?', 1)
        )
      FROM public.listing_images li
      JOIN public.listings l ON l.id = li.listing_id
      WHERE l.status = 'available'
         OR (
           l.status IN ('sold', 'archived')
           AND COALESCE(l.specifications->>'photos_purged', 'false') <> 'true'
           AND (l.auto_delete_at IS NULL OR l.auto_delete_at > NOW())
           AND (l.sold_at IS NULL OR l.sold_at > NOW() - INTERVAL '7 days')
         )

      UNION

      -- Active profile avatars
      SELECT DISTINCT
        split_part(substring(p.avatar_url from position('/listing-images/' in p.avatar_url) + 16), '?', 1)
      FROM public.profiles p
      WHERE p.avatar_url IS NOT NULL 
        AND p.avatar_url LIKE '%/listing-images/%'

      UNION

      -- Active or unexpired sold cover images in cover_image_url column
      SELECT DISTINCT
        split_part(substring(l.cover_image_url from position('/listing-images/' in l.cover_image_url) + 16), '?', 1)
      FROM public.listings l
      WHERE (
        l.status = 'available'
        OR (
          l.status IN ('sold', 'archived')
          AND COALESCE(l.specifications->>'photos_purged', 'false') <> 'true'
          AND (l.auto_delete_at IS NULL OR l.auto_delete_at > NOW())
          AND (l.sold_at IS NULL OR l.sold_at > NOW() - INTERVAL '7 days')
        )
      ) 
        AND l.cover_image_url LIKE '%/listing-images/%'

      UNION

      -- Active or unexpired sold cover images in specifications
      SELECT DISTINCT
        split_part(substring((l.specifications->>'coverImage') from position('/listing-images/' in (l.specifications->>'coverImage')) + 16), '?', 1)
      FROM public.listings l
      WHERE (
        l.status = 'available'
        OR (
          l.status IN ('sold', 'archived')
          AND COALESCE(l.specifications->>'photos_purged', 'false') <> 'true'
          AND (l.auto_delete_at IS NULL OR l.auto_delete_at > NOW())
          AND (l.sold_at IS NULL OR l.sold_at > NOW() - INTERVAL '7 days')
        )
      ) 
        AND l.specifications->>'coverImage' LIKE '%/listing-images/%'
    )
  LIMIT 50;
$$;

REVOKE ALL ON FUNCTION public.get_orphan_storage_paths() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_orphan_storage_paths() TO service_role;


-- Trigger to automatically unlink expired sold or deleted listings from buyers' saved_items
CREATE OR REPLACE FUNCTION public.fn_auto_unlink_expired_saved_items()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF (NEW.status IN ('sold', 'archived') AND (
        (NEW.sold_at IS NOT NULL AND NEW.sold_at <= NOW() - INTERVAL '7 days')
        OR (NEW.auto_delete_at IS NOT NULL AND NEW.auto_delete_at <= NOW())
        OR (NEW.specifications->>'photos_purged' IN ('true', 'TRUE', 't'))
     ))
     OR NEW.status IN ('deleted', 'hidden')
  THEN
    DELETE FROM public.saved_items WHERE listing_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_unlink_expired_saved_items ON public.listings;
CREATE TRIGGER trg_auto_unlink_expired_saved_items
  AFTER INSERT OR UPDATE OF status, sold_at, auto_delete_at, specifications
  ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_auto_unlink_expired_saved_items();


-- Verification Function: get_listings_cleanup_summary
DROP FUNCTION IF EXISTS public.get_listings_cleanup_summary();
CREATE OR REPLACE FUNCTION public.get_listings_cleanup_summary()
RETURNS TABLE (
  verification_check TEXT,
  count_in_database INT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, storage, pg_temp
AS $$
  SELECT 
    'Remaining Photos in listing_images for Sold Listings' AS verification_check,
    (SELECT count(*)::int FROM public.listing_images WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'sold')) AS count_in_database
  UNION ALL
  SELECT 
    'Orphan Photos in listing_images (No listing exists)',
    (SELECT count(*)::int FROM public.listing_images WHERE listing_id NOT IN (SELECT id FROM public.listings))
  UNION ALL
  SELECT 
    'Remaining Sold Items in saved_items table',
    (SELECT count(*)::int FROM public.saved_items WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'sold'))
  UNION ALL
  SELECT 
    'Sold Listings with Photos Purged = true (Data Kept For Seller Only)',
    (SELECT count(*)::int FROM public.listings WHERE status = 'sold' AND specifications->>'photos_purged' = 'true')
  UNION ALL
  SELECT 
    'Active Available Listings in Database',
    (SELECT count(*)::int FROM public.listings WHERE status = 'available')
  UNION ALL
  SELECT 
    'Remaining Files in Storage Bucket listing-images',
    (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'listing-images');
$$;

REVOKE ALL ON FUNCTION public.get_listings_cleanup_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_listings_cleanup_summary() TO service_role;


-- =========================================================================
-- 17. SUSPENDED EMAILS TABLE & AUTO-SYNC
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.suspended_emails (
  email TEXT PRIMARY KEY,
  reason TEXT DEFAULT 'Violation of community guidelines',
  suspended_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.suspended_emails ENABLE ROW LEVEL SECURITY;

-- Revoke blanket public / client read access to protect student privacy
DROP POLICY IF EXISTS "Allow read on suspended_emails" ON public.suspended_emails;
REVOKE ALL ON public.suspended_emails FROM anon, authenticated, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suspended_emails TO service_role;

CREATE OR REPLACE FUNCTION public.sync_suspended_email()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.is_suspended = true AND (OLD IS NULL OR OLD.is_suspended IS DISTINCT FROM true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      INSERT INTO public.suspended_emails (email, suspended_at)
      VALUES (lower(trim(NEW.email)), now())
      ON CONFLICT (email) DO NOTHING;
    END IF;
  ELSIF NEW.is_suspended = false AND (OLD IS NOT NULL AND OLD.is_suspended = true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      DELETE FROM public.suspended_emails WHERE email = lower(trim(NEW.email));
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_sync_suspended_email ON public.profiles;
CREATE TRIGGER trg_sync_suspended_email
  AFTER INSERT OR UPDATE OF is_suspended ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_suspended_email();

CREATE OR REPLACE FUNCTION public.is_email_suspended(p_email TEXT)
RETURNS BOOLEAN AS $$
BEGIN
  IF p_email IS NULL OR trim(p_email) = '' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.suspended_emails 
    WHERE email = lower(trim(p_email))
  ) OR EXISTS (
    SELECT 1 FROM public.profiles 
    WHERE lower(trim(email)) = lower(trim(p_email)) AND is_suspended = true
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.is_email_suspended(TEXT) TO anon, authenticated, service_role;


-- =========================================================================
-- 18. CROSS-DEVICE EMAIL RATE LIMITING (RECOVERY & VERIFICATION)
-- Enforces max 3 emails per account per hour across all devices (PC & Mobile)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.email_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  rate_type TEXT NOT NULL DEFAULT 'recovery',
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_rate_limits_lookup 
  ON public.email_rate_limits (lower(trim(email)), rate_type, requested_at DESC);

ALTER TABLE public.email_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.email_rate_limits FROM anon, authenticated, public;
GRANT ALL ON public.email_rate_limits TO service_role;

-- Backward-compatible table alias
CREATE TABLE IF NOT EXISTS public.password_recovery_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.password_recovery_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.password_recovery_rate_limits FROM anon, authenticated, public;
GRANT ALL ON public.password_recovery_rate_limits TO service_role;

-- RPC: Check rate limit for any email & type (max 3 per hour)
CREATE OR REPLACE FUNCTION public.check_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := lower(trim(p_email));
  v_type TEXT := CASE WHEN lower(trim(COALESCE(p_type, ''))) = 'verification' THEN 'verification' ELSE 'recovery' END;
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 THEN
    RETURN jsonb_build_object('allowed', false, 'count', 0, 'max', 3, 'remaining_attempts', 0, 'message', 'Email is required.');
  END IF;

  SELECT count(*), min(requested_at)
  INTO v_count, v_oldest
  FROM public.email_rate_limits
  WHERE lower(trim(email)) = v_clean_email
    AND rate_type = v_type
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 requests have already been sent to this email in the last hour.'
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', false,
    'count', v_count,
    'max', 3,
    'remaining_attempts', (3 - v_count),
    'minutes_left', 0
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- RPC: Atomically reserve / record an attempt for any email & type
CREATE OR REPLACE FUNCTION public.record_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := lower(trim(p_email));
  v_type TEXT := CASE WHEN lower(trim(COALESCE(p_type, ''))) = 'verification' THEN 'verification' ELSE 'recovery' END;
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 THEN
    RETURN jsonb_build_object('allowed', false, 'count', 0, 'max', 3, 'remaining_attempts', 0, 'message', 'Email is required.');
  END IF;

  -- Auto-deduplicate burst duplicate records created within 10 seconds of each other
  PERFORM pg_advisory_xact_lock(hashtext('email_rl:' || v_clean_email || ':' || v_type));

  SELECT count(*), min(requested_at)
  INTO v_count, v_oldest
  FROM public.email_rate_limits
  WHERE lower(trim(email)) = v_clean_email
    AND rate_type = v_type
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 requests have already been sent to this email in the last hour.'
    );
  END IF;

  -- Insert new attempt
  INSERT INTO public.email_rate_limits (email, rate_type, requested_at)
  VALUES (v_clean_email, v_type, now());

  v_count := v_count + 1;
  IF v_oldest IS NULL THEN
    v_oldest := now();
  END IF;

  -- Auto-cleanup records older than 24 hours
  DELETE FROM public.email_rate_limits
  WHERE requested_at < now() - INTERVAL '24 hours';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', true,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', false,
    'count', v_count,
    'max', 3,
    'remaining_attempts', GREATEST(0, 3 - v_count),
    'minutes_left', 0
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- RPC: Cancel / rollback a reservation if email dispatch failed
CREATE OR REPLACE FUNCTION public.cancel_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS void AS $$
BEGIN
  DELETE FROM public.email_rate_limits
  WHERE id = (
    SELECT id FROM public.email_rate_limits
    WHERE lower(trim(email)) = lower(trim(p_email))
      AND rate_type = COALESCE(NULLIF(trim(p_type), ''), 'recovery')
      AND requested_at > now() - INTERVAL '30 seconds'
    ORDER BY requested_at DESC
    LIMIT 1
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Aliases for backward compatibility
CREATE OR REPLACE FUNCTION public.check_recovery_rate_limit(p_email TEXT)
RETURNS jsonb AS $$
BEGIN
  RETURN public.check_email_rate_limit(p_email, 'recovery');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.record_recovery_attempt(p_email TEXT)
RETURNS void AS $$
BEGIN
  PERFORM public.record_email_rate_limit(p_email, 'recovery');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.check_email_rate_limit(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_email_rate_limit(TEXT, TEXT) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_recovery_rate_limit(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_recovery_attempt(TEXT) TO anon, authenticated;

-- Ensure no duplicate rate-limit triggers exist on auth.users (enforcement is handled safely via record_email_rate_limit)
DROP TRIGGER IF EXISTS trg_enforce_email_rate_limit ON auth.users;
DROP FUNCTION IF EXISTS public.check_auth_email_rate_limit();

-- Atomic listing update RPC (synchronized from atomic_listing_and_cleanup.sql)
CREATE OR REPLACE FUNCTION public.save_listing_atomically(p_id uuid, p_patch jsonb, p_images text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  current_row public.listings;
  patched public.listings;
  v_clean_patch jsonb := COALESCE(p_patch, '{}'::jsonb);
  v_synced_cover TEXT;
  image text;
BEGIN
  SELECT * INTO current_row FROM public.listings WHERE id=p_id FOR UPDATE;
  IF current_row.id IS NULL OR current_row.seller_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Listing is unavailable or caller is not its owner';
  END IF;
  IF current_row.specifications ? '_cleanup_claim' THEN RAISE EXCEPTION 'Photo cleanup is in progress. Please retry shortly.'; END IF;
  IF p_images IS NOT NULL THEN
    IF cardinality(p_images)>5 OR cardinality(p_images)<1 THEN RAISE EXCEPTION 'One to five photos required'; END IF;
    FOREACH image IN ARRAY p_images LOOP
      IF image IS NULL OR image !~ '^(/images/|https?://)' OR image ~* '(data:|blob:|javascript:)' OR position('..' in image) > 0 THEN
        RAISE EXCEPTION 'Permanent photo URL required';
      END IF;
    END LOOP;
    DELETE FROM public.listing_images WHERE listing_id=p_id;
    INSERT INTO public.listing_images(listing_id,image_url,sort_order)
      SELECT p_id, url, ROW_NUMBER() OVER (ORDER BY first_ord) - 1
      FROM (
        SELECT url, MIN(ordinality) AS first_ord
        FROM unnest(p_images) WITH ORDINALITY AS photos(url, ordinality)
        GROUP BY url
      ) deduped;
  END IF;
  SELECT cover_image_url INTO v_synced_cover FROM public.listings WHERE id=p_id;
  SELECT * INTO patched FROM jsonb_populate_record(current_row, v_clean_patch);
  IF v_clean_patch ? 'cover_image_url' THEN
    IF patched.cover_image_url IS NOT NULL AND (
      patched.cover_image_url !~ '^(/images/|https?://)' OR patched.cover_image_url ~* '(data:|blob:|javascript:)' OR position('..' in patched.cover_image_url) > 0
    ) THEN
      patched.cover_image_url := v_synced_cover;
    END IF;
  ELSE
    patched.cover_image_url := v_synced_cover;
  END IF;
  UPDATE public.listings SET title=patched.title, price=patched.price, category=patched.category,
  condition=patched.condition, description=patched.description, pickup_location=patched.pickup_location,
  negotiable=patched.negotiable,status=patched.status,sold_at=patched.sold_at,auto_delete_at=patched.auto_delete_at,
  cover_image_url=patched.cover_image_url,specifications=patched.specifications,updated_at=now() WHERE id=p_id;
  RETURN jsonb_build_object('success',true);
END; $$;
REVOKE ALL ON FUNCTION public.save_listing_atomically(uuid,jsonb,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_listing_atomically(uuid,jsonb,text[]) TO authenticated;

-- =========================================================================
-- Razorpay Listing Boost Schema & Tamper Protection
-- =========================================================================
ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS boosted_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS boost_tier TEXT;

CREATE INDEX IF NOT EXISTS idx_listings_boosted_until
  ON public.listings (boosted_until DESC)
  WHERE boosted_until IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.boost_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL CHECK (plan_id IN ('urgent', 'quick', 'spotlight', 'spotlight_ext')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  razorpay_order_id TEXT NOT NULL UNIQUE,
  razorpay_payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  boost_applied_at TIMESTAMPTZ
);

ALTER TABLE public.boost_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own boost orders" ON public.boost_orders;
CREATE POLICY "Users can read own boost orders"
  ON public.boost_orders
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON public.boost_orders FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON public.boost_orders FROM anon, authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.boost_orders FROM authenticated;

CREATE OR REPLACE FUNCTION public.guard_listing_boost_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.boosted_until IS NOT NULL OR NEW.boost_tier IS NOT NULL THEN
        RAISE EXCEPTION 'Boost fields can only be set through verified server payment.';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.boosted_until IS DISTINCT FROM OLD.boosted_until OR NEW.boost_tier IS DISTINCT FROM OLD.boost_tier THEN
        RAISE EXCEPTION 'Boost fields can only be modified through verified server payment.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_listing_boost_fields ON public.listings;
CREATE TRIGGER trg_guard_listing_boost_fields
  BEFORE INSERT OR UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_listing_boost_fields();







