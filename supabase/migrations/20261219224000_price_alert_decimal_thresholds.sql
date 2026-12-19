ALTER TABLE public.saved_price_alerts
  ALTER COLUMN target_price TYPE numeric(12,2),
  ALTER COLUMN last_notified_price TYPE numeric(12,2);
