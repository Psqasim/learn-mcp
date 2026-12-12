-- Step 20, after review: remember that a subscription has ended. Stripe's event
-- times have a one-second resolution, so a payment and a cancellation from the
-- same second can't be ordered by time. A payment for a subscription that has
-- already ended is refused instead.
ALTER TABLE sales.checkout_sessions ADD COLUMN ended_at timestamptz;
