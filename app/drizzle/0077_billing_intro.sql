-- Existing subscriptions have no offer marker and retain their original discounts.
ALTER TABLE board_billing ADD COLUMN paid_offer TEXT CHECK (paid_offer IN ('continuing', 'intro', 'regular'));
ALTER TABLE board_billing ADD COLUMN intro_ends_at INTEGER;
ALTER TABLE board_billing ADD COLUMN intro_notice_sent_at INTEGER;
ALTER TABLE board_billing ADD COLUMN intro_notice_retry_at INTEGER;
CREATE INDEX board_billing_intro_due_idx ON board_billing(intro_ends_at)
  WHERE paid_offer = 'intro' AND intro_notice_sent_at IS NULL;
