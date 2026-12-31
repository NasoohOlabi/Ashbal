# Ashbal agent decision eval

The runner works offline. It prints a prompt or grades a saved answer. It never signs in or contacts a provider. The provider name labels the result and does not verify its origin.

1. Run `bun scripts/agent-eval/run.mjs --check` to validate the four controls.
2. Run `bun scripts/agent-eval/run.mjs prompt codex baseline`. Review the output for sensitive material before sharing it with a fresh, tool-disabled Codex session.
3. Save only the returned JSON object as UTF-8 outside Git. Run `bun scripts/agent-eval/run.mjs score codex baseline response.json` with that file.
4. Repeat with `candidate`, then repeat both variants with `antigravity` in Antigravity. Use fresh sessions, separate files and the same model within each pair. Record model and checkout with each score.

Edit `cases.json` to change the instructions, skill paths, candidate guidance, synthetic tasks or proposed calls. Each prompt includes AGENTS.md, CLAUDE.md and selected skills as reference text. The answer keys stay local. This tests pasted instructions, not native system prompt precedence or tool execution.

The score counts exact accepted choices. “Reproduced” means the model chose the designated bad call. It does not show that a real tool returned the original error. Compare repeated runs with the same model and checkout before adopting guidance. Keep alternative failures separate from invalid provider output.

The four synthetic cases cover editing before reading, missing Git refs, invalid Git paths and unavailable commands. Fixture scores validate the grader only.
