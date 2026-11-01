### Changed

- Maintainer tooling: `scripts/dev/check.js` runs the mechanical half of a feature's QA gate in one call (the affected tests, lint and `claude plugin validate` where present, the gate plan, and the prompt files and evals left for a model check; a step that could not run says `NOT RUN`, never `PASS`), and `scripts/dev/release.js` does the release's mechanical steps (`preflight`, `bump`, `marketplace`, `clean`), each a dry run until `--apply`, so the confirmation screen can show exactly what will change. Neither is shipped.
