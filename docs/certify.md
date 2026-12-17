# Verify a fixture policy against the Cloud gate

Run `npm run certify` from the clean checkout of the revision analyzed on SonarQube Cloud main. This requires network access to SonarQube Cloud, a working Tirion provider, Chrome and the project's Node dependencies. Two live model sessions may consume provider quota. Use `SONAR_PROJECT_KEY` to select the Cloud project and `TIRION_BIN` to select a local Tirion executable.

The command creates a fresh `runs/certify-…` directory. It checks the Cloud gate, runs the 32 mid-edit trials with Tirion review, replays the approved policy in isolated fixtures, then queries the gate again. Each receipt pins the project, branch, revision, Cloud analysis ID, observation time and Omega workflow ID. The two workflows may independently retrieve the same Cloud analysis.

Look for these files in the printed directory.

- `before.json` and `after.json` contain the two Cloud observations.
- `report.html` shows the six original false saves and their controls.
- `reports/` contains separate Tirion investigator and judge responses.
- `candidate-*/comparison.json` and `candidate-*/report.html` show the replay with both wire keys accepted and omitted preferences preserved.

A zero exit requires a matching clean revision, two passing gate observations, consistent Omega evidence, distinct Tirion sessions, a positive judge decision, unchanged assertions and zero remaining failures. A missing gate, stale revision, provider interruption or rejected candidate stops the check. Earlier evidence can remain after failure. The presence of a receipt alone does not certify a run.

This checks the bundled fixture policy only. The Cloud gate applies to the checked-out commit. The policy runs in memory and does not create a new code revision. No merge or deployment occurs. This short check does not count as the six-hour unattended run.

## A candidate that failed

In [this replay](evidence/rejected.json), the investigator proposed dual editor support and resetting omitted preferences. The judge allowed a test. On revision `9c83be7`, certification stopped on the expected-policy check. We independently ran the verifier on that exact proposal. Editor failures disappeared, but two profile failures remained. No change was merged from the proposal.

Certification now accepts either allowlisted behavior for each field into verification. It checks that the investigator, judge and proposal agree and that the proposal stays unchanged. Chrome tests every original assertion. A remaining failure returns a nonzero status. The prompt also states the requirement to preserve a newsletter opt-out on name-only edits.

A second live review on `0a7a94c` withheld a dual-read, preserve-preferences proposal. Certification stopped before replay. The judge returned only `REJECT`, so we have no explanation for that decision. The review prompt now labels the observed losses as baseline measurements and explains that a test vote authorizes only isolated replay. A judge can still withhold a candidate. The [offline comparison](evidence/comparison.html) works without a model account.
