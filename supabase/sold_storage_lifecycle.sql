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
    NEW.sold_at := NOW();
    NEW.auto_delete_at := NOW() + INTERVAL '7 days';
  -- Protect existing sold timestamps from client tampering while listing remains sold
  ELSIF NEW.status = 'sold' AND OLD.status = 'sold' THEN
    IF current_user <> 'service_role' THEN
      NEW.sold_at := OLD.sold_at;
      NEW.auto_delete_at := OLD.auto_delete_at;
    END IF;
  -- When item is relisted back to available, immediately cancel auto-delete
  ELSIF NEW.status = 'available' AND OLD.status = 'sold' THEN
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

-- 5. Grant required permissions to service_role for backend cleanup runner
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, UPDATE ON public.listings TO service_role;
GRANT SELECT, DELETE ON public.listing_images TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ROUTINES TO service_role;
