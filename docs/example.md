# Two releases, one open tab

With Node 24.2+, Chrome and the project dependencies installed, run this from the repository root.

```sh
npm run example
```

Open the printed `report.html` link. Select the mid-edit transition from **old** to **new**. The browser saw **Saved** and HTTP 200. A separate browser context reopened the editor and read the previous draft. The opposite transition reproduces the same failure during rollback.

The example starts two independent HTTP servers on ephemeral loopback ports. They share a disposable SQLite draft. The old build sends and accepts `body`. The new build uses `content`. When an old tab sends a field the new server no longer recognizes, that server acknowledges an empty edit.

The standard [journey](../examples/journey.mjs) runs through the same [adapter](adapter.md) you can use for your own app. It resets the synthetic draft between trials. In this example the server switch is local to the browser routing layer. No live release changes or production data are involved.

## Verify the repair

```sh
npm run example -- --fixed
```

Both servers now accept both names. Compare these expected counts with the two reports.

| Release switch | Original builds | Compatible builds |
|---|---:|---:|
| Before navigation | 4 kept | 4 kept |
| After typing, before save | 2 kept, 2 lost | 4 kept |
| After save, before reopening | 4 kept | 4 kept |

Each command creates a new directory under `runs/` and prints its absolute report URL. Pass `--dir runs/my-first-example` after `--` to choose a fresh output folder. Keep `results.json` for the individual observations and `verification.json` for the summary. The servers close when the check finishes.

The example exits successfully when the observed outcomes match the table, including both deliberate regressions in the original builds. Missing evidence, unexpected outcomes or an unavailable browser make it fail. For your own app, use [the check command](adapter.md) directly so that a lost edit fails the check.
