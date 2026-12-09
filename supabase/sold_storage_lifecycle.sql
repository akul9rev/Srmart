-- =========================================================================
-- SRMART STORAGE LIFECYCLE: 7-DAY SOLD LISTING PHOTO CLEANUP
-- Non-destructive, 100% ₹0 storage optimization.
--
-- Automatically sets sold_at and auto_delete_at (7 days) when status -> 'sold'.
-- Automatically resets sold_at and auto_delete_at to NULL when status -> 'available' (relist).
-- Allows 'archived' status so expired listings have their photos removed while
-- preserving the listing row, buyer-seller conversations, and messages.
-- =========================================================================

-- 1. Add sold_at and auto_delete_at columns if not present
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS sold_at TIMESTAMPTZ;
ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS auto_delete_at TIMESTAMPTZ;

-- 2. Allow 'archived' in listings status check constraint
DO $$
BEGIN
  ALTER TABLE public.listings DROP CONSTRAINT IF EXISTS listings_status_check;
  ALTER TABLE public.listings ADD CONSTRAINT listings_status_check 
    CHECK (status IN ('available', 'sold', 'hidden', 'archived'));
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- 3. Automatic sold & relist lifecycle trigger
CREATE OR REPLACE FUNCTION public.handle_listing_sold_lifecycle()
RETURNS TRIGGER AS $$
BEGIN
  -- When item is marked sold, compute 7-day auto-delete deadline
  IF NEW.status = 'sold' AND (OLD.status IS DISTINCT FROM 'sold') THEN
    IF NEW.sold_at IS NULL THEN
      NEW.sold_at := NOW();
    END IF;
    IF NEW.auto_delete_at IS NULL THEN
      NEW.auto_delete_at := NEW.sold_at + INTERVAL '7 days';
    END IF;
  -- Protect existing sold timestamps from client tampering while listing remains sold
  ELSIF NEW.status = 'sold' AND OLD.status = 'sold' THEN
    -- Only protect against client-role tampering (auth.role() = 'authenticated' or 'anon')
    -- Allow direct database admins/testers (postgres, supabase_admin, service_role) to update sold_at / auto_delete_at freely
    IF current_user IN ('authenticated', 'anon') OR (COALESCE(current_setting('request.jwt.claim.role', true), '') IN ('authenticated', 'anon')) THEN
      IF NEW.sold_at IS NOT NULL AND OLD.sold_at IS NOT NULL AND NEW.sold_at <> OLD.sold_at THEN
        NEW.sold_at := OLD.sold_at;
      END IF;
      IF NEW.auto_delete_at IS NOT NULL AND OLD.auto_delete_at IS NOT NULL AND NEW.auto_delete_at <> OLD.auto_delete_at THEN
        NEW.auto_delete_at := OLD.auto_delete_at;
      END IF;
    ELSE
      -- Automatically keep auto_delete_at in sync when tester/admin updates sold_at
      IF NEW.sold_at IS NOT NULL AND (OLD.sold_at IS NULL OR NEW.sold_at <> OLD.sold_at) AND (NEW.auto_delete_at = OLD.auto_delete_at OR NEW.auto_delete_at IS NULL) THEN
        NEW.auto_delete_at := NEW.sold_at + INTERVAL '7 days';
      END IF;
    END IF;
  -- When item is relisted back to available (also guard hidden -> available bypass)
  ELSIF NEW.status = 'available' AND OLD.status IN ('sold', 'archived', 'hidden') THEN
    -- HARD GUARD: Do NOT allow relisting if 7-day period has passed or photos have been purged!
    IF (OLD.auto_delete_at IS NOT NULL AND OLD.auto_delete_at <= NOW())
       OR (OLD.sold_at IS NOT NULL AND OLD.sold_at <= NOW() - INTERVAL '7 days')
       OR (OLD.specifications->>'photos_purged' = 'true') THEN
      RAISE EXCEPTION 'Cannot relist expired listing after 7-day retention period. Photos have been permanently deleted.';
    END IF;
    NEW.sold_at := NULL;
    NEW.auto_delete_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_handle_listing_sold_lifecycle ON public.listings;
CREATE TRIGGER trg_handle_listing_sold_lifecycle
  BEFORE UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_listing_sold_lifecycle();

-- 4. Fast partial index for daily cleanup runner
CREATE INDEX IF NOT EXISTS idx_listings_sold_auto_delete 
  ON public.listings(status, auto_delete_at) 
  WHERE status = 'sold' AND auto_delete_at IS NOT NULL;

-- 5. Helper function to simulate an expired sold listing for testing
CREATE OR REPLACE FUNCTION public.test_expire_sold_listing(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_count INT := 0;
  v_seller_id UUID;
BEGIN
  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = p_listing_id;
  IF v_seller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  IF (auth.uid() IS NULL OR auth.uid() <> v_seller_id) AND current_user NOT IN ('postgres', 'service_role') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: You can only test-expire your own listings.');
  END IF;

  -- 1. Remove rows from listing_images table
  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  -- 2. Update listing row: sold 8 days ago, clean specs, mark photos_purged
  UPDATE public.listings
  SET status = 'sold',
      sold_at = NOW() - INTERVAL '8 days',
      auto_delete_at = NOW() - INTERVAL '1 day',
      specifications = (
        COALESCE(specifications, '{}'::jsonb)
        - 'coverImage'
        - 'cover_image'
        - 'originalImages'
        - 'coverViewImages'
        - 'coverViewConfigs'
        - 'savedCropConfigs'
        || jsonb_build_object('photos_purged', true)
      ),
      updated_at = NOW()
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'images_table_rows_deleted', v_count,
    'message', 'Listing successfully marked as sold 8 days ago with photos purged.'
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.test_expire_sold_listing(UUID) TO postgres;
GRANT EXECUTE ON FUNCTION public.test_expire_sold_listing(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.test_expire_sold_listing(UUID) TO service_role;

-- 6. Grant required permissions to service_role for backend cleanup runner
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, UPDATE ON public.listings TO service_role;
GRANT SELECT, DELETE ON public.listing_images TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ROUTINES TO service_role;
