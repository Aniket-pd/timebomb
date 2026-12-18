# Timebomb

**Your users keep typing during a deploy. Does Save still work?**

Timebomb opens a real Chrome tab, edits a document, switches the server release between typing and saving, then checks the stored text in an independent browser context. It catches a deceptively clean failure. The server replied `200`, the button said **Saved**, and the document still contained yesterday's text.

[Watch the 2m 09s demo](https://raw.githubusercontent.com/Aniket-pd/timebomb/main/docs/evidence/night-shift.mp4) · [Download the morning report](https://raw.githubusercontent.com/Aniket-pd/timebomb/main/docs/evidence/morning.html) · [Cloud quality gate](https://sonarcloud.io/dashboard?id=Aniket-pd_timebomb)

![A Timebomb report showing six false saves and the failing editor transition](docs/evidence/report.png)

## Reproduce one in under a minute

Install Node 24.2+ and Google Chrome. To use an alternate Chromium executable, set `CHROME_PATH`. The fixture demo runs locally without API keys. Node may print an experimental warning for its built-in SQLite driver.

```sh
git clone https://github.com/Aniket-pd/timebomb.git
cd timebomb
npm ci
npm run demo -- --dir runs/first
npm run replay -- editor-old-new-typed-1
npm run replay -- editor-old-new-typed-1 --policy dual-preserve
```

Open the printed `report.html` in any browser. Click a matrix cell for the write acknowledgement, independently read value, timeline and replay command. Each run also saves machine-readable evidence. Reusing a directory with the same plan resumes completed work. Use a fresh directory under `runs/` after changing code.

**Want to test your own app?** [Connect two local releases](docs/adapter.md) using the [example Playwright journey](examples/journey.mjs). Supply the edit, save, read and reset hooks. Use a disposable shared database because this check resets the state before each case. Try [two local HTTP builds](docs/example.md) first. The first command leaves a report of the upgrade and rollback failures. The second tests the same journeys after both servers accept either field name.

```sh
npm run example
npm run example -- --fixed
```

## What the demo proves

Two intentionally fragile fixtures make the failures repeatable. One renames an editor field from `body` to `content`. The other resets an omitted newsletter preference when an older tab submits a name edit. **Prepare** accepts both formats while sending the old one. **Activate** accepts both and sends the new one.

| Measured run | Cases | Failures |
|---|---:|---:|
| Baseline after typing | 32 | 6 |
| Same assertions with proposed compatibility policy | 32 | 0 |

Download the [offline comparison](docs/evidence/comparison.html) and switch between **Before** and **After**. Select a repaired pair to copy both replay commands. [Comparison receipt](docs/evidence/comparison.json) · [Omega event log](docs/evidence/agent-review.jsonl) · [Crash drill](docs/evidence/crash.jsonl).

These are fixture results. A deployment that pins every request to the original server may never expose a given pairing. A failing simulated pair is a reason to inspect your routing. We do not infer production incidence or a safe date to retire an old client.

## Run the agents

Install [Tirion](https://www.tirioncode.com/) and configure a model using `tirion auth login --setup`. Set `TIRION_BIN` if the binary is outside `~/.local/bin`. An optional `TIMEBOMB_MODEL` overrides the configured model. Model calls use your provider's quota.

```sh
npm run demo -- --dir runs/review --review
npm run verify -- runs/review
```

1. **Investigate.** An [Omega](https://github.com/future-agi/omega) workflow schedules real browser trials on a bounded pool. Each trial has its own SQLite database. The writer and the independent reader use separate contexts.
2. **Verify.** Omega checks case completeness and same-release controls. Two supervised Tirion sessions receive aggregate counts. An investigator proposes a small compatibility policy and an independent judge can decline to test it. Free-form agent text never becomes executable code.
3. **Retry the same assertions.** The verify command accepts only allowlisted policy choices and checks the expected values against the originals. The policy acts on the bundled fixtures only. It does not modify your app, merge changes or deploy anything.

The review step is opt-in. Keep source data private. Custom hooks execute as trusted local Node code. Review their reset and network behavior before running them.

## Run and measure

| Command | Use |
|---|---|
| `npm run shift -- --dir runs/full --seeds 4` | Vary text input and switch before navigation, mid-edit and after save. |
| `npm run demo -- --fail-on-loss` | Return a failing status for any lost edit. The supplied demo is deliberately red. |
| `npm run drill` | Kill a separate Chrome worker mid-run and verify no completed case repeats across the restart. |
| `npm run bench` | Compare pooled serial and parallel execution with outcome checks. |
| `npm run speed` | Compare fresh contexts with one worker against pooled contexts with three. Includes process startup and checks all 32 outcomes. |
| `npm test` | Run the browser, recovery, CLI, report and adapter tests. |

One Node 24.8 / Chrome 159 run measured **11.58 seconds vs 6.70 seconds** end to end on 32 cases. Hardware, Chrome startup and background work affect throughput. The comparison changes both parallelism and context reuse.

## What happened overnight

The [overnight worker](https://github.com/Aniket-pd/timebomb/tree/6f521ed) ran from 01:57:42 to 08:01:01 IST on 18 December 2026. The [audit](docs/evidence/overnight.json) found one continuous session spanning 6 hours and 3 minutes. The [timestamped log](docs/evidence/night.jsonl) contains one receipt per batch. Full case files stay local.

- **306,816 baseline checks** covered 3,196 input seeds across 799 batches. All 76,704 same-release controls passed.
- **19,176 lost edits** reproduced six failing transitions in deliberately incompatible fixtures. Many inputs reproduce the same bug.
- **Four batches received agent reviews** at the start and around hours two, four and six. Each independent 384-case replay went from 24 failures to zero. The candidate was tested on those four batches only.

The [morning report](docs/evidence/morning.html) shows the affected transitions and replay commands. The separate [crash drill](docs/recovery.md) interrupted a different process. A later [fixture certification](docs/evidence/certified.json) pins two successful Cloud observations to [revision 32048cf](https://github.com/Aniket-pd/timebomb/tree/32048cf), including the proposal and the measured comparison. [Two unsuccessful attempts](docs/certify.md) illustrate where review can stop.

## Overnight operation

```sh
npm run night -- runs/overnight --review
```

The night driver tests four new input seeds per Omega batch. It varies combining marks, Unicode scripts, markup, text lengths and line breaks. It stops after 6.05 active hours, 10,000 seeds or a low-space interruption. A clock target is not a guarantee of six uninterrupted hours. Keep the machine awake and verify the timestamped evidence. The optional investigator and judge run at the start and approximately every two active hours. If a model call fails, its report is marked incomplete and the independent browser sweep continues.

Run `npm run morning -- runs/overnight` for the [interactive morning report](docs/morning.md). It groups repeated observations by transition and shows which batch actually tested the candidate. Open `latest.html` for the last complete batch. `latest.json` has cumulative counts. `night.jsonl` tracks session starts, durations, evidence digests and proposal outcomes. Every batch has an independent `audit.jsonl` and per-trial evidence. Repeating the command resumes the same directory. An interrupted run must be identified as such. [How to reproduce crash recovery](docs/recovery.md).

Use `npm run audit -- runs/overnight` to cross-check completed receipts, digests and unique IDs against Omega logs. The checker separates sessions and conservatively splits gaps over one minute between batches. It cannot certify that no human interacted with the computer.

## Verify the Cloud gate

See [Timebomb on SonarQube Cloud](https://sonarcloud.io/dashboard?id=Aniket-pd_timebomb). Run `npm run gate` from a checkout of public main. Set `SONAR_PROJECT_KEY` if your Cloud key differs from `Aniket-pd_timebomb`. The Omega task looks up the latest main analysis and queries the gate by analysis ID only if the Git revision exactly matches HEAD. An older green build, missing credentials, absent revision or unavailable service gives a nonzero exit. Each call prints a fresh directory containing the Omega journal and `receipt.json`. No automatic merge is performed.

For a single end-to-end check, run [`npm run certify`](docs/certify.md) in a clean checkout of the revision on main. It requires a configured Tirion provider and makes two model calls. Omega checks the Cloud gate before the baseline and again after the candidate replay. Certification verifies a fixture policy against a checked source revision. It grants no permission to merge or deploy.

## Build and quality

Created for [WeMakeDevs Night Shift](https://www.wemakedevs.org/hackathons/nightshift). Tirion was the primary coding agent. It authored the initial modules and tests, generated revisions and applied SonarQube fixes. Codex coordinated the builds and independent reviews, edited integration code, improved performance, wrote tests and verified results. Gemini models powered Tirion sessions. The captioned demo combines actual Tirion exports, browser reports and terminal recordings from asciinema, rendered with xterm, Canvas and FFmpeg. Long terminal pauses are shortened. The local SonarQube Community Build scan covers `src/` and `test/`. SonarQube Cloud automatically analyzes pushes to main. The default quality gate is unchanged.

MIT licensed. Issues with a minimal failing journey are welcome.

