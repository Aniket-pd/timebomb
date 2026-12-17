# Check a local app across two releases

Use two trusted local test servers and a disposable, shared test database. Timebomb will reset that database before **every** new case. It only runs one case at a time. Stop any other processes that write to the same records.

## Try the integration

From the project root, with Node 24.2+, dependencies and Chrome installed, run `node --test test/external.test.mjs`. The test starts two independent temporary HTTP servers, exercises the sample hooks in Chrome, checks both directions of a field rename and resumes the completed run. It cleans up its temporary results. No deployment or external account is required.

## Connect your app

1. Start the old and new builds on different ports using plain HTTP at `127.0.0.1`. Point both at the same isolated test records. Keep authentication, hosted assets and real customer data out of this test.
2. Copy [the example journey](../examples/journey.mjs) and edit its path, selectors, save endpoint and reset logic. The sample expects an editor at `/editor`, a test-only reset endpoint at `POST /test/reset` and a write to `PATCH /draft`. You can reset a local database directly in your hook instead.
3. Keep the trusted .mjs journey inside the checkout, outside generated folders. Choose a fresh directory under `runs/`. Symbolic links and traversal are rejected.

```sh
node scripts/check.mjs \
  --old http://127.0.0.1:4101 \
  --new http://127.0.0.1:4102 \
  --journey examples/journey.mjs \
  --dir runs/my-local-check
```

Use `--seeds 3` to exercise three deterministic inputs. The default is one. If you omit `--dir`, each invocation gets a new results directory. To recover an interrupted run, reuse the exact command and directory without changing either app or its data model. Omega reuses completed observations and restarts the interrupted case with a reset. A changed hook file, URL or seed count invalidates the manifest. Use a **fresh directory after a repair**, even when the ports stay the same. Timebomb cannot infer a build change behind a running server.

## Journey contract

The module's default export supplies the following hooks. Only load trusted code. This is executable Node.js with your local permissions.

| Hook | Responsibility |
| --- | --- |
| `path` | Local route such as `/editor`. Defaults to `/`. |
| `reset({oldURL, newURL, seed})` | Restore deterministic synthetic state before every trial. Keep the initial value distinct from the intended edit. |
| `edit(page, seed)` | Perform the edit and return the exact expected string. Do not submit yet. |
| `save(page)` | Submit, await the actual write response and UI confirmation, then return `{status, message}` with a numeric HTTP status and the displayed string. |
| `read(page)` | In a fresh context, wait for the app to finish loading persisted state. Return the observed string without editing it. |

For multiple fields, return the same deterministic string format from edit and read. Include values that must stay unchanged. A successful trial requires both a 2xx write and an exact match. An unexpected timeout or hook exception interrupts the run so it can be investigated and retried.

## What the report means

Each seed produces 12 trials. For each of the four release pairs, Timebomb switches the server before navigation, after editing and after saving. Same-release checks are controls. The mixed trials after editing are where old JavaScript submits to a newer service or vice versa. The after-save trials test whether the other release can read what was written.

Open the printed report URL for details. The run directory contains `results.json` for every trial, `verification.json` for the comparison against matching controls, and `audit.jsonl` for progress. If either matching control failed, treat a failed cross-release case as inconclusive. A forced pairing proves what that combination did in the lab. Actual deployment routing may prevent the pairing.

| Exit status | Meaning |
| --- | --- |
| 0 | All observations passed |
| 1 | Incomplete run, invalid setup or infrastructure error |
| 2 | At least one failed observation, including failed controls |

## Scope and isolation

The browser keeps the old server's origin throughout. Timebomb forwards same-origin requests to the active local port and blocks other origins, redirects, service workers and WebSockets. Use relative API URLs and directly loaded pages. Each write and read uses a separate browser context. No sign-in state carries over to verification.

The app servers and hooks themselves must be local-only. Browser routing cannot sandbox arbitrary Node.js code, server-side integrations or a machine's network. Disable outbound integrations in both builds, and keep sensitive values out of inputs, confirmations, logs and reports. Do not run this against production data.
