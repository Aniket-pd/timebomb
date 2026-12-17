# Recover an interrupted shift

Run **`npm run drill`** for an automated check with Chrome. It creates a new disposable directory, starts its own worker, waits for three completions and a new in-flight case, then sends that worker SIGKILL. It repeats the same command and checks the workflow IDs, handoff, controls and 32 unique completions. This command never accepts an existing worker or run directory.

When the process dies after committing a case file but before logging it, recovery validates that the case was started. It appends a new completion with `recovered: true` and the recovery timestamp. No execution duration is inferred.

## Manual drill

Start a small run in a new directory from the repository root with dependencies installed and Chrome available.

```sh
node src/cli.mjs demo --workers 1 --dir runs/crash-check &
worker=$!
tail -F runs/crash-check/audit.jsonl
```

Once several cases have completed, stop following the log with Ctrl+C. Check that the background job is still the running demo before sending the signal. If it already finished, use a fresh directory. This is a separate crash drill. Do not interrupt the qualifying six-hour run.

```sh
jobs -l
kill -KILL "$worker"
wait "$worker"
node src/cli.mjs demo --workers 1 --dir runs/crash-check
```

The wait command should report that the child was killed. Use the same directory, plan, target revision and review setting on the second invocation. The engine rejects a changed plan or review setting. When the target code changes, use a fresh directory. If the run already finished, the second invocation validates the saved results without replaying the trials.

## What resumed

On December 18, 2026 (IST), a separate drill used the real Chrome editor fixture with all 16 typed transitions at seed 1, one worker and no model review. The supervising process sent SIGKILL to the Node worker as the third case started. A new process launched Chrome and continued the same directory.

| Observed evidence | Result |
| --- | --- |
| Shift ID | `ab808480-aebc-47bf-b05d-5dbcbc1c2b9d` |
| First Omega workflow | `workflow_run_1324bf75-be22-4101-b7ba-69af5b852110` |
| Resumed Omega workflow | `workflow_run_5000fa4c-314e-49d8-90b3-88672a003d93` |
| Started / completed | 17 / 16 |
| Previously completed cases reused | 2 |
| Interrupted case restarted from its seed | `editor-old-activate-typed-1` |
| Independently read drafts | 12 kept, 4 changed despite HTTP 200 |
| Same-release controls | All passed |

The CLI demo includes both editor and profile journeys, so its total will differ from the editor-only drill. For an automated test independent of browser installation, run `node --test test/shift.test.mjs`. Its child process uses a small file round trip and an actual SIGKILL to test the same Omega runner.

## Where the evidence lives

- `manifest.json` binds the immutable plan and review setting to the shift. A SQLite exclusive lease prevents concurrent writers and is released when the owning process dies.
- `checkpoint.json` contains the latest Omega checkpoint. `journal.json` records durable tool outcomes. A new workflow invocation gets a new Omega ID while the application keeps the same shift ID.
- `cases/<id>.json` is committed by atomic rename before progress is reported. An unfinished browser trial restarts from a clean fixture. Live tabs do not survive process death. Keep custom journeys isolated and replay-safe.
- `audit.jsonl` records timestamps, case events, workflow IDs and handoffs. Check the resumed workflow's `investigate.handoff` for reused cases. Case files are authoritative if the process dies between a rename and a log append.
- `verification.json` summarizes independent validation of the persisted evidence. A cross-version mismatch needs both same-release controls to pass for classification as a regression.
- `agent-review.json` records successful optional review. External reviewers need their own idempotency for effects interrupted before acknowledgement. `done.json` marks successful completion and binds an ordered evidence digest to this run.

The recovery guarantee concerns worker-process interruption on a local filesystem. Machine power loss and tampering are outside this drill.
