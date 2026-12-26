# Pricing

Pay per event, with two events:

| Event                  | Price   | When                                             |
| ---------------------- | ------- | ------------------------------------------------ |
| `transcript` (primary) | $0.0009 | Once for every row with `status: "ok"`           |
| `run-start`            | $0.002  | Once per run, together with its first transcript |

Everything else is free: videos without captions, deleted or private videos, blocked pages, links that aren't videos, and runs that return no transcript at all.

- **Don't add `apify-default-dataset-item`.** It charges for every row, the free ones included.
- **Why there is a start fee:** starting the server costs about $0.0011 however many videos a run has (measured 2026-12-26), which is more than one transcript earns.
- **The buyer's cost limit:** the first transcript is only returned if the limit covers it together with the start fee ($0.0029). Links the limit doesn't cover come back as free `not_processed` rows.
- If `run-start` has no price in the Console, the Actor skips it.
