### Changed
- **Breaking: the `skills/browser-testing/scripts/ci_gate.js` forwarder is removed.** It only
  forwarded to the CI gate and printed a deprecation notice. A pipeline that still calls the old
  path now fails with "module not found"; change it to
  `<plugin-root>/skills/test-execution/scripts/ci_gate.js`. Flags, exit codes and the verdict JSON
  are unchanged.
