ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS chat_enabled boolean NOT NULL DEFAULT true;

-- Keep existing subscriptions enabled. New devices opt in from Chat.
ALTER TABLE public.push_subscriptions
  ALTER COLUMN chat_enabled SET DEFAULT false;
