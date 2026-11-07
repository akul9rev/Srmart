-- =========================================================================
-- LISTING IMAGES RLS POLICIES FIX
-- Ensures listing owners can manage, insert, update, and delete images
-- =========================================================================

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

DROP POLICY IF EXISTS "Listing owners can manage listing images" ON public.listing_images;
CREATE POLICY "Listing owners can manage listing images"
  ON public.listing_images FOR ALL TO authenticated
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

