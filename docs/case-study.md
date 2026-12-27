# Case study: no missed call goes unanswered

A reference build, not a client result. SMS is faked.

## Summary

Home-service crews often cannot answer the phone while on a job. This system texts the caller back, waits for a reply, and hands the lead to the owner either way. The owner stops being the only thing that remembers to follow up.

## Value model

| Input | Value |
|---|---|
| Missed calls per week | 10 [Assumption] |
| Share recovered as booked jobs | 10% [Assumption] |
| Average job value | $300 [Assumption] |
| Recovered revenue per month | about $1,300 [Estimate] |

10 calls x 4.33 weeks x 10% x $300. Replace all three inputs with the business's own numbers. SMS and hosting costs are not included.

## Safety guarantees, in plain English

- One phone call should produce one text, even if the event arrives twice or the system restarts.
- If the system cannot tell whether a text went out, it does not guess. It tells the owner to call.
- No reply is still a lead: the owner is told to call back.
- The messages are fixed text. No AI writes to customers.

Limits of these guarantees are listed in the [README](../README.md#known-limits).

## Monthly retainer work

1. **Delivery watch:** review failed, retried, and unconfirmed sends, and fix the cause.
2. **Response tuning:** adjust message wording and reply timeout from reply-rate data.
3. **Safe updates:** replay recorded histories before each change, then deploy.
