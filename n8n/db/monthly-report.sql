-- The four numbers in the retainer's monthly report, plus what needs a look.
-- psql ... -v month=2027-01-01 -v tz=America/New_York -f db/monthly-report.sql
WITH bounds AS (
  SELECT :'month'::timestamp AT TIME ZONE :'tz' AS a, (:'month'::timestamp + interval '1 month') AT TIME ZONE :'tz' AS b
)
SELECT
  (SELECT count(*) FROM calls, bounds WHERE created_at >= a AND created_at < b AND decision <> 'owner')            AS missed_calls,
  (SELECT count(*) FROM calls, bounds WHERE created_at >= a AND created_at < b AND sms_status = 'sent')            AS texts_sent,
  (SELECT count(*) FROM messages, bounds WHERE created_at >= a AND created_at < b AND kind = 'classify')           AS replies,
  (SELECT count(*) FROM messages, bounds WHERE created_at >= a AND created_at < b AND category = 'urgent')         AS urgent_replies,
  (SELECT count(*) FROM dlq_events, bounds WHERE created_at >= a AND created_at < b)                               AS failures,
  (SELECT count(*) FROM dlq_events WHERE resolved_at IS NULL)                                                      AS failures_still_open;
