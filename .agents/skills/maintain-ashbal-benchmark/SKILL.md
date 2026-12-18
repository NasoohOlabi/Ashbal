---
name: maintain-ashbal-benchmark
description: Update Ashbal’s Docker benchmark journeys and synthetic fixtures after feature or workload changes.
disable-model-invocation: true
---

# Maintain the Ashbal benchmark

Read [the performance lab runbook](../../../scripts/performance/README.md) and the affected entries in [the Halaqa feature map](../verify-halaqa/features/README.md).

1. Trace the feature from the user action to its visible outcome. Extend the existing journey that exercises that path or add a named one. For writes, assert the saved outcome with a reload, authorized API read or an independent browser. For append-only records use a correction or clear action where it is part of the workflow.
2. Keep fixture accounts and records synthetic. Tune scale and distributions with approved aggregate data. Use the runbook’s workload profile to compare shapes and preserve deliberate edge cases, including inactive records, mixed languages and varying ledger histories.
3. Run the benchmark smoke profile and the full profile for any changed workload outside smoke. Check the raw reports and confirm Docker removed the run’s containers and databases. Keep the benchmark opt-in.
4. Record the journey and fixture changes and report any unsupported paths. Generate a new baseline when the protocol, fixture or measured path changes. Compare fresh runs with the same protocol when attributing a change to the application.

For staff navigation, update the `staff-tabs` journey in both Docker profiles. Dispatch trusted input, wait for visible destination content, and keep pre-click setup outside the timer. Measure navigation control geometry through the transition so movement associated with recent input is captured. Record skeleton, loading and blank episodes, plus repeated API reads. Cover English and Arabic across desktop, Android portrait, and 800 × 360 Android landscape. Keep raw observations and synthetic screenshots, summarize the results in the card and HTML report, and update the workload fingerprint and protocol when the measured behavior changes.
