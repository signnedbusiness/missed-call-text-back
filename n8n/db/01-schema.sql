-- State and decisions live in SQL so they are atomic and portable (Postgres here, Supabase in production).

CREATE TABLE settings (
  id                  int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  business_name       text NOT NULL,
  twilio_number       text NOT NULL,
  twilio_account_sid  text NOT NULL,
  owner_phone         text NOT NULL,            -- calls forward here; alerts go here
  sms_template        text NOT NULL,
  ring_seconds        int  NOT NULL DEFAULT 18, -- keep shorter than the owner's voicemail pickup
  cooldown_minutes    int  NOT NULL DEFAULT 60,
  public_url          text NOT NULL,            -- exactly what Twilio calls; used to verify signatures
  twilio_api_base     text NOT NULL,
  anthropic_api_base  text NOT NULL,
  alert_webhook_url   text NOT NULL,            -- failure alerts, independent of Twilio
  classifier_request  jsonb
);

CREATE TABLE calls (
  call_sid    text PRIMARY KEY,
  caller      text NOT NULL,
  decision    text NOT NULL,
  sms_status  text,                             -- pending | sent | failed | stuck
  sms_sid     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX calls_caller_idx ON calls (caller, created_at);

CREATE TABLE messages (
  message_sid text PRIMARY KEY,
  sender      text NOT NULL,
  body        text NOT NULL,
  kind        text NOT NULL,
  category    text,                             -- urgent | quote | other | needs_human | stuck
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE opt_outs (
  phone      text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dlq_events (
  id          bigserial PRIMARY KEY,
  source      text NOT NULL,
  ref         text,
  error       text NOT NULL,
  context     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  alerted_at  timestamptz,
  resolved_at timestamptz
);

-- One decision per missed call: send | duplicate | invalid_number | owner | opted_out | held | cooldown
CREATE FUNCTION claim_missed_call(p_call_sid text, p_caller text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE s settings; d text;
BEGIN
  SELECT * INTO s FROM settings WHERE id = 1;
  -- Serialize concurrent calls from one number so the cooldown cannot race.
  PERFORM pg_advisory_xact_lock(hashtext(p_caller));
  IF EXISTS (SELECT 1 FROM calls WHERE call_sid = p_call_sid) THEN RETURN 'duplicate'; END IF;

  d := CASE
    -- +266696687 and +7378742833 are what carriers send for blocked caller ID.
    WHEN p_caller !~ '^\+[1-9][0-9]{7,14}$' OR p_caller IN ('+266696687', '+7378742833') THEN 'invalid_number'
    WHEN p_caller IN (s.owner_phone, s.twilio_number) THEN 'owner'
    WHEN EXISTS (SELECT 1 FROM opt_outs WHERE phone = p_caller) THEN 'opted_out'
    -- A failed or unconfirmed send may have gone out. Hold this caller until a person resolves it.
    WHEN EXISTS (SELECT 1 FROM dlq_events WHERE source IN ('text_back', 'sweeper')
                 AND resolved_at IS NULL AND context->>'caller' = p_caller) THEN 'held'
    WHEN EXISTS (SELECT 1 FROM calls
                 WHERE caller = p_caller AND decision = 'send' AND sms_status <> 'failed'
                   AND created_at > now() - make_interval(mins => s.cooldown_minutes)) THEN 'cooldown'
    ELSE 'send'
  END;

  INSERT INTO calls (call_sid, caller, decision, sms_status)
  VALUES (p_call_sid, p_caller, d, CASE WHEN d = 'send' THEN 'pending' END);
  RETURN d;
END $$;

-- duplicate | owner | opt_out | opt_in | classify
CREATE FUNCTION claim_inbound_sms(p_sid text, p_from text, p_body text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE s settings; k text; word text := upper(btrim(p_body, E' \t\r\n.!'));
BEGIN
  SELECT * INTO s FROM settings WHERE id = 1;
  k := CASE
    WHEN p_from IN (s.owner_phone, s.twilio_number) THEN 'owner'
    WHEN word IN ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT') THEN 'opt_out'
    WHEN word IN ('START', 'UNSTOP') THEN 'opt_in'
    ELSE 'classify'
  END;

  INSERT INTO messages (message_sid, sender, body, kind) VALUES (p_sid, p_from, p_body, k)
  ON CONFLICT (message_sid) DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  IF k = 'opt_out' THEN INSERT INTO opt_outs (phone) VALUES (p_from) ON CONFLICT DO NOTHING; END IF;
  IF k = 'opt_in'  THEN DELETE FROM opt_outs WHERE phone = p_from; END IF;
  RETURN k;
END $$;

CREATE FUNCTION save_category(p_sid text, p_category text, p_detail text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE messages SET category = p_category WHERE message_sid = p_sid;
  IF p_category = 'needs_human' THEN
    INSERT INTO dlq_events (source, ref, error) VALUES ('classifier', p_sid, p_detail);
  END IF;
  RETURN p_category;
END $$;

-- Catches work that was claimed but never finished (process killed mid-run).
CREATE FUNCTION sweep_stuck() RETURNS int
LANGUAGE plpgsql AS $$
DECLARE a int; b int;
BEGIN
  WITH c AS (
    UPDATE calls SET sms_status = 'stuck'
    WHERE sms_status = 'pending' AND created_at < now() - interval '5 minutes'
    RETURNING call_sid, caller)
  INSERT INTO dlq_events (source, ref, error, context)
  SELECT 'sweeper', call_sid, 'text-back never confirmed; check Twilio before re-sending',
         jsonb_build_object('caller', caller) FROM c;
  GET DIAGNOSTICS a = ROW_COUNT;

  WITH m AS (
    UPDATE messages SET category = 'stuck'
    WHERE kind = 'classify' AND category IS NULL AND created_at < now() - interval '5 minutes'
    RETURNING message_sid, sender, body)
  INSERT INTO dlq_events (source, ref, error, context)
  SELECT 'sweeper', message_sid, 'reply never classified', jsonb_build_object('sender', sender, 'body', body) FROM m;
  GET DIAGNOSTICS b = ROW_COUNT;
  RETURN a + b;
END $$;
