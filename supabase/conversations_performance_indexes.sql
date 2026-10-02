-- =========================================================================
-- SRMART #7 DATABASE PERFORMANCE INDEXES
-- Non-destructive, safe ₹0 optimization.
-- Eliminates table scans on conversations, listings, saved items, and notifications.
--
-- Instructions: Run this script once in the Supabase Dashboard SQL Editor.
-- =========================================================================

-- 1. Composite index for buyer inbox conversations sorted by recency
CREATE INDEX IF NOT EXISTS idx_conversations_buyer_last_msg 
  ON public.conversations(buyer_id, last_message_at DESC NULLS LAST);

-- 2. Composite index for seller inbox conversations sorted by recency
CREATE INDEX IF NOT EXISTS idx_conversations_seller_last_msg 
  ON public.conversations(seller_id, last_message_at DESC NULLS LAST);

-- 3. Index on conversations last_message_at for general ordering
CREATE INDEX IF NOT EXISTS idx_conversations_last_message_at 
  ON public.conversations(last_message_at DESC NULLS LAST);

-- 4. Foreign-key index on saved_items(listing_id) for cascade deletes
CREATE INDEX IF NOT EXISTS idx_saved_items_listing_id 
  ON public.saved_items(listing_id);

-- 5. Composite index on notifications for user inbox sorted by recency
CREATE INDEX IF NOT EXISTS idx_notifications_user_created 
  ON public.notifications(user_id, created_at DESC);

-- 6. Composite index on listings for marketplace feed (status filter + recent order)
CREATE INDEX IF NOT EXISTS idx_listings_status_created 
  ON public.listings(status, created_at DESC);
