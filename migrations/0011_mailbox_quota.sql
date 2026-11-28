-- Sign-in code emails are limited per mailbox, not per spelling of the address: victim+1@ and victim+2@
-- reach the same inbox (src/signin.ts#mailboxKey). Additive only: older rows have no mailbox and expire.
ALTER TABLE login_codes ADD COLUMN mailbox TEXT;
CREATE INDEX login_codes_mailbox ON login_codes(mailbox, created_at);
CREATE INDEX email_tokens_email ON email_tokens(email COLLATE NOCASE, created_at);
