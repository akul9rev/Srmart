BEGIN;

ALTER TABLE public.boost_payment_refunds
  DROP CONSTRAINT IF EXISTS boost_payment_refunds_state_check;

ALTER TABLE public.boost_payment_refunds
  ADD CONSTRAINT boost_payment_refunds_state_check
  CHECK (state IN ('pending', 'submitted', 'refunded', 'failed'));

COMMIT;
