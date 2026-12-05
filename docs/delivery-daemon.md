# Running the delivery daemon

The daemon runs continuously on a dedicated Linux server. It dispatches explicitly
submitted jobs, one at a time, into operator-provided feature checkouts. Each
checkout needs an existing Scaffold feature on its feature branch, with a
recorded direction approval and completed design. The daemon tracks dispatch
in SQLite. Scaffold continues to own the feature graph, receipts, and checkpoints.

## Setup

Use Node.js 24, Bash, coreutils and util-linux `flock`. Configure Codex,
the Delivery MCP server, the repository skills, Scaffold, and the independent
reviewer for the same unprivileged service account. Give that account exclusive
use of the job checkouts and the queue directory. Use a persistent local disk
for both. The service should use credentials scoped to local delivery. Keep
merge and publishing credentials outside the worker account.

Under that account, configure the following paths for the service and operator
commands. Use the checked-out pipeline's `scripts/delivery-daemon` on PATH or
invoke it by absolute path.

```sh
export DELIVERY_QUEUE_DB=/var/lib/delivery/queue.sqlite
export DELIVERY_WORKER=/opt/delivery-pipeline/scripts/delivery-codex-worker.mjs

delivery-daemon submit TEAM-123 /var/lib/delivery/checkouts/TEAM-123
delivery-daemon status
delivery-daemon run
```

Run `delivery-daemon run` as a foreground service under the server's process
manager. On systemd, keep the daemon and its subprocesses in one service
cgroup and give `TimeoutStopSec` enough time to drain the active job. SIGTERM
stops dispatch and lets the active worker finish. Worker output goes to the
service logs. `run --once` processes at most one eligible job and exits.

The Codex worker launches a fresh noninteractive session using the configured
Delivery MCP and feature-delivery skill. It reports success after reading a
current Scaffold validation result for the same feature instance, branch,
task revision, and clean Git HEAD. Its final reply and process exit alone are
insufficient. Feature acceptance and publishing remain operator actions.

## Queue behavior

- The queue allows one unfinished job per canonical checkout directory. Use
  dedicated checkouts and keep their paths and branches stable while jobs are
  open. Submission is an operator action. This version does not poll a ticket
  provider or create checkouts.
- A custom executable at `DELIVERY_WORKER` receives the feature ID and
  job ID as two arguments, with the checkout as its working directory.
  Exit 0 means verified completion. Exit 75 asks for a retry and may only be
  used when replay is safe. Retries back off from one minute. Other failures,
  timeouts, and interrupted dispatches are blocked for operator review.
  The Codex worker uses operator review for every failure.
- After a crash, confirm the old worker has stopped and reconcile the checkout
  and Scaffold receipts before running `delivery-daemon requeue JOB_ID`.
  Requeue resets the attempt budget. If the Scaffold instance was replaced,
  treat it as new work requiring scope approval before submitting it.
- Optional settings are `DELIVERY_WORKER_TIMEOUT_MS` (one hour),
  `DELIVERY_MAX_ATTEMPTS` (three), and `DELIVERY_POLL_MS` (two seconds).
  Review model and escalation settings belong to the worker's Delivery MCP
  configuration and tool calls.
