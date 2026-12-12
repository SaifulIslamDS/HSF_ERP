# Local release corrections, 12 December 2026

Finance rejects expired proofs after lock waits on both initial writes and
completed replays. A failed reservation leaves a denial audit and no new key.
Demo schema version 4 preserves the version 3 finance records. Use the
pre-upgrade checkpoint for rollback if the local demo is upgraded.

The preview PIN does not open the ERP dashboard. Production directs visitors
to institutional sign-in and excludes synthetic routes. The frontend build
now generates its workspace dependencies before Next.js. The API health
entry is unchanged. This local correction authorizes no hosted rollout.
