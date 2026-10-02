-- =========================================================================
-- SRMART STORAGE BUCKET HARDENING (PROMPT #6)
-- Run this in your Supabase Dashboard SQL Editor to enforce server-side limits
-- =========================================================================

-- 1. Enforce 5 MB maximum file size limit and MIME-type restrictions on 'listing-images' bucket
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types) 
VALUES (
  'listing-images',
  'listing-images',
  true,
  5242880, -- 5 MB (5,242,880 bytes)
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO UPDATE SET
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
