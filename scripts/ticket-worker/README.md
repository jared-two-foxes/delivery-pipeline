# Run one Linear ticket in Docker

This prototype takes one manually selected Linear ticket through the existing Pi delivery skills. It keeps the checkout and Scaffold state between runs, then exports a Git bundle and a JSON report after checking the current validation record and its retained evidence. Add `--publish` to push the checked commit and create or look up a draft PR.

## Build and run

Run these commands from the delivery-pipeline root on Linux with Docker, Node 24, Git and GNU `timeout` available. For a private target repository or draft PR publication, configure host Git authentication and authenticate `gh` for the target.

```sh
docker build -f scripts/ticket-worker/Dockerfile -t delivery-ticket-worker .
node scripts/ticket-worker/run.mjs OWNER/REPO main SA-123 PROVIDER/MODEL
```

Set `LINEAR_API_KEY` to a read-only key. Export the chosen model provider key and, if different, the review provider key used by the pipeline. The launcher forwards `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `OPENCODE_API_KEY` when set. It keeps host GitHub credentials on the host. Choose a small ticket with clear acceptance criteria and a target that builds with the image's Node, Python and Rust tools. Add repository-specific system packages or services to a derivative image if the checks require them. Set `TICKET_WORKER_IMAGE` to select that image. The prototype builds against current upstream tools, so record the image ID when comparing runs.

Passing the ticket and repository explicitly is the dispatch decision. Use tickets suitable for normal software development in repositories you trust to build and test. Pi and the test commands share the container and its model and Linear credentials. The container runs without added capabilities and has no host home directory or Docker socket mounted. It has network access.

## Results and retry

The default checkout and reports live under `.ticket-worker/OWNER/REPO/LINEAR-ID/`. Set `TICKET_WORKER_STATE` to use another location. This is a dedicated clone, including its own Git and Scaffold state. The timeout defaults to one hour and is configurable with `TICKET_WORKER_TIMEOUT` in seconds.

On success, `result.json` lists the checked commit, validation status, evidence reference and checks. `checked.bundle` contains the branch. On a blocker, inspect the worker output and retained checkout. Reuse the same command to continue a compatible Scaffold feature or re-export an already checked commit. A lock prevents concurrent runs for the same checkout. If the supervisor was killed and left a lock directory, inspect its container ID, stop any surviving worker, then remove the lock before retrying.

To exercise publication, rerun the command with `--publish`. An existing PR for the same branch, base and head is reused. If the target branch moves while you test, the job remains bound to its original baseline. Choose a fresh ticket for a fresh baseline, or reconcile the existing feature through the normal delivery tools.

For the feasibility test, first verify that a small ticket produces a bundle and report. Then interrupt a run after a checkpoint and rerun the same ticket to exercise recovery. Try publication only once you have a suitable test repository. This slice uses manual dispatch. Linear polling, webhooks and service-level queue recovery are subsequent steps.
