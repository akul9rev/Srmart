-- =========================================================================
-- PERMANENTLY BLOCK GOOGLE AVATAR URLS FROM PUBLIC.PROFILES
-- Enforces that no Google OAuth picture, ggpht, gstatic, or googleusercontent
-- URL can EVER be inserted, updated, or stored in public.profiles.
-- Even in the event of an OAuth synchronization glitch or client payload error,
-- this BEFORE INSERT OR UPDATE trigger forcefully neutralizes the avatar to NULL.
-- =========================================================================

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

-- Purge any existing Google avatar URLs from all user profiles in database
UPDATE public.profiles
SET avatar_url = NULL
WHERE avatar_url ILIKE '%google%'
   OR avatar_url ILIKE '%ggpht%'
   OR avatar_url ILIKE '%gstatic%';
