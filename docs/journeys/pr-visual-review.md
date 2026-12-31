# PR visual review

A contributor opening or updating a PR against main gets both `Verify` and `Visual review`. A description edit refreshes the evidence check without canceling or restarting code validation. Require both results on the current revision before merging.

Run `bash scripts/test-ui-review.sh` for missing, stale and corrected evidence. On a non-UI PR, edit the description once and confirm that only PR evidence starts and the Validation run ID stays the same. For UI changes, follow [the evidence procedure](../../CONTRIBUTING.md#visual-review).
