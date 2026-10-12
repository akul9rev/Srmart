-- =========================================================================
-- MIGRATION: Preserve Chats & Messages When Listing Is Deleted
-- =========================================================================
-- 1. Allows conversations.listing_id to be nullable so deletion of a listing
--    never cascades into deleting the entire conversation or message history.
-- 2. Modifies the foreign key constraint to ON DELETE SET NULL.
-- =========================================================================

BEGIN;

-- Step 1: Make listing_id nullable in public.conversations
ALTER TABLE public.conversations 
  ALTER COLUMN listing_id DROP NOT NULL;

-- Step 2: Drop existing foreign key constraint if present
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (
        SELECT constraint_name 
        FROM information_schema.table_constraints 
        WHERE table_schema = 'public' 
          AND table_name = 'conversations' 
          AND constraint_type = 'FOREIGN KEY'
          AND constraint_name LIKE '%listing%'
    ) LOOP
        EXECUTE 'ALTER TABLE public.conversations DROP CONSTRAINT ' || quote_ident(r.constraint_name);
    END LOOP;
END $$;

-- Step 3: Re-add foreign key constraint with ON DELETE SET NULL
ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_listing_id_fkey
  FOREIGN KEY (listing_id)
  REFERENCES public.listings(id)
  ON DELETE SET NULL;

-- Step 4: Update status check constraint to allow 'deleted' as well
DO $$
DECLARE
    c RECORD;
BEGIN
    FOR c IN (
        SELECT constraint_name 
        FROM information_schema.table_constraints 
        WHERE table_schema = 'public' 
          AND table_name = 'listings' 
          AND constraint_type = 'CHECK'
          AND constraint_name LIKE '%status%'
    ) LOOP
        EXECUTE 'ALTER TABLE public.listings DROP CONSTRAINT ' || quote_ident(c.constraint_name);
    END LOOP;
END $$;

ALTER TABLE public.listings 
  ADD CONSTRAINT listings_status_check 
  CHECK (status IN ('available', 'sold', 'hidden', 'deleted', 'archived'));

COMMIT;
