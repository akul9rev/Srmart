-- Migration: Allow 2-character titles for listings (e.g., 'AC', 'TV', 'Fan', 'Bed')
-- Updates the CHECK constraint on public.listings.title to allow BETWEEN 2 AND 150 characters

ALTER TABLE public.listings DROP CONSTRAINT IF EXISTS listings_title_check;
ALTER TABLE public.listings ADD CONSTRAINT listings_title_check CHECK (char_length(title) BETWEEN 2 AND 150);
