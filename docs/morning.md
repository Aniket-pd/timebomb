# Morning report

Run `node scripts/morning.mjs runs/night-20261218` from the repository root. Open `artifacts/morning.html` in a browser. Regenerate it to include later completed batches. This standalone snapshot has no network dependencies. Filter the table by journey, then copy a command to replay a specific observed baseline failure from the repository root.

The generator reads newline-terminated receipts and the corresponding finished batch evidence. It never opens active worker state for writing. Each baseline batch covers four seeds, two synthetic journeys, four tab builds, four server builds and three deployment moments. Every failed cross-version trial needs two matching passing controls before it counts as a regression. Multiple seeds can reproduce the same failing transition. These observation counts do not estimate how many distinct root causes exist.

A Tirion investigator proposes a compatibility policy. A separate Tirion session assesses it for testing. Only a measured candidate with matching verification, completion and audit records can supply the before-and-after values. Candidate trials remain separate from baseline totals. The report does not export prompts, responses, session IDs, application fields or screenshots.

All timestamps use UTC. Active duration sums completed batch durations and includes review time. Use `npm run audit -- runs/night-20261218` to inspect session continuity separately.
