-- SMS OTP challenges for pharmacy phone control. Only keyed HMAC digests live here: no raw phone
-- number, no IP address and no plaintext code. Expired rows are deleted opportunistically and by the
-- five-minute cron, so the 1-hour and daily rate limits stay in relay_rate_limits.
CREATE TABLE IF NOT EXISTS otp_verifications (
  id TEXT PRIMARY KEY,
  phone_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS otp_verifications_phone ON otp_verifications(phone_hash, created_at);
CREATE INDEX IF NOT EXISTS otp_verifications_expiry ON otp_verifications(expires_at);
