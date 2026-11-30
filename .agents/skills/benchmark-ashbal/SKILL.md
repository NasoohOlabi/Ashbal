---
name: benchmark-ashbal
description: Run Ashbal’s local Docker benchmark and compare the current checkout with a saved baseline.
disable-model-invocation: true
---

# Benchmark Ashbal

Read [the performance lab runbook](../../../scripts/performance/README.md). Run from the requested checkout in PowerShell with a unique label. Use `-Profile smoke` for a harness check and the default profile when asked to benchmark the application.

1. Check the branch, commit and working tree. Install the locked dependencies and Chromium as described in the runbook. Use disposable synthetic fixtures and keep the existing dev services running.
2. Run `./scripts/performance/benchmark.ps1 -Label <label>`. For a comparison pass `-Baseline <saved-label>` and use comparable hardware, workload and browser settings. Save the baseline before editing. Repeat both measurements before claiming a timing improvement.
3. Read the manifest and card. Confirm the expected stages passed and the report contains the requested metrics. On failure, link the partial report and identify the first failed stage and its evidence.
4. Link the versioned HTML and the card. Report the checkout, fixture scale, status, relevant measurements and comparison limits. Treat mobile emulation and loopback sync as local measurements.
