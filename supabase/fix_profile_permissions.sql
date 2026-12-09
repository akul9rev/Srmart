-- =========================================================================
-- FIX: Profile Update & Select Permissions for Supabase RLS
-- =========================================================================
-- Restores table-level SELECT and UPDATE permissions for authenticated users
-- so that profile avatar removals, photo updates, and department changes
-- are immediately persisted to public.profiles.
-- =========================================================================

BEGIN;

-- 1. Ensure expected profile columns exist, then grant column-scoped SELECT and UPDATE access
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;

REVOKE SELECT, UPDATE ON public.profiles FROM anon, authenticated;
GRANT SELECT (id, full_name, department, year_of_study, avatar_url, is_suspended, created_at, updated_at) ON public.profiles TO anon, authenticated;
GRANT INSERT (id, full_name, email, department, year_of_study, phone, avatar_url) ON public.profiles TO authenticated;
GRANT UPDATE (full_name, department, year_of_study, phone, avatar_url, updated_at) ON public.profiles TO authenticated;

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

-- 6. Backfill seller_name in existing listings specifications from profiles
UPDATE public.listings l
SET specifications = jsonb_set(
  COALESCE(l.specifications, '{}'::jsonb),
  '{seller_name}',
  to_jsonb(p.full_name)
)
FROM public.profiles p
WHERE l.seller_id = p.id
  AND p.full_name IS NOT NULL
  AND p.full_name <> 'SRM Student';

-- 7. Backfill seller_department and seller_year in existing listings specifications
UPDATE public.listings l
SET specifications = jsonb_set(
  jsonb_set(
    COALESCE(l.specifications, '{}'::jsonb),
    '{seller_department}',
    to_jsonb(COALESCE(p.department, '—'))
  ),
  '{seller_year}',
  to_jsonb(COALESCE(p.year_of_study, '—'))
)
FROM public.profiles p
WHERE l.seller_id = p.id;

COMMIT;

-- 8. Notify PostgREST to immediately refresh its schema cache
NOTIFY pgrst, 'reload schema';
