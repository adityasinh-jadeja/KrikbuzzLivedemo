-- Browsers that asked for wicket alerts. Each row covers one match and is deleted when that match ends.
CREATE TABLE push_subscriptions (
  endpoint   text PRIMARY KEY,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  match_id   text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle      int  NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_match ON push_subscriptions (match_id, cycle);

-- The key pair that proves to push services who is sending. Made on first use, and shared by every server.
CREATE TABLE push_keys (
  id          int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key  text NOT NULL,
  private_key text NOT NULL
);
