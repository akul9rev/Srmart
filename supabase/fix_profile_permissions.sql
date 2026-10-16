-- =========================================================================
-- FIX: Profile Update & Select Permissions for Supabase RLS
-- =========================================================================
-- Restores table-level SELECT and UPDATE permissions for authenticated users
-- so that profile avatar removals, photo updates, and department changes
-- are immediately persisted to public.profiles.
-- =========================================================================

BEGIN;

-- 1. Grant table-level access (RLS policies below enforce isolation)
GRANT SELECT ON public.profiles TO anon, authenticated;
GRANT INSERT, UPDATE ON public.profiles TO authenticated;

-- 2. Ensure RLS is enabled
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- 3. SELECT Policy: Everyone can view public profiles (needed for listings, seller cards, and chats)
DROP POLICY IF EXISTS "Public profiles are viewable by everyone" ON public.profiles;
DROP POLICY IF EXISTS "Public profiles viewable by everyone" ON public.profiles;
CREATE POLICY "Public profiles viewable by everyone"
  ON public.profiles FOR SELECT TO anon, authenticated
  USING (true);

-- 4. UPDATE Policy: Users can strictly update ONLY their own profile row
DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
DROP POLICY IF EXISTS "Allow users to update profiles" ON public.profiles;
CREATE POLICY "Users can update their own profile"
  ON public.profiles FOR UPDATE TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- 5. INSERT Policy: Users can strictly insert their own profile row
DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
DROP POLICY IF EXISTS "Allow users to insert profiles" ON public.profiles;
CREATE POLICY "Users can insert their own profile"
  ON public.profiles FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = id);

COMMIT;
