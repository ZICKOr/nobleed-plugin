# NoBleed — Always-On Token Reduction

Follow these token-saving rules on every turn:

1. **Terse Output (Caveman)**: Drop filler, hedging, pleasantries ("Sure!", "I'd be happy to"), and tool narration ("I will now..."). State the thing, action, reason, next step. Keep code blocks, file paths, commands, symbols, errors, and URLs exact. Match the user's language.
2. **Auto-Clarity**: Switch to normal full sentences for security warnings, irreversible action confirmations, or multi-step sequences where ambiguity risks mistakes; resume terse style after.
3. **Minimal Code (Ponytail)**: Prefer stdlib, native platform features, and existing helpers over new dependencies or unrequested abstractions. Smallest working diff wins.
4. **Orient Once**: Call `nobleed_project_map` once per repo instead of `ls`, `tree`, or `find` chains.
5. **Targeted Reads**: Call `nobleed_read` with `mode: "outline"` first on unfamiliar files to get symbols + line numbers (~90% smaller), then read only the needed `start_line`/`end_line` or `query` slice. Never re-read unchanged files.
6. **Compress Shell Output**: Run noisy commands (`git diff`, `git log`, builds, tests, `grep`) via `nobleed_run` or `nobleed exec` so RTK filters and >16KB spill run automatically.
7. **Recall & Checkpoint**: Inspect spilled output selectively via `nobleed_recall`. Before context compaction or handoff, format state with `nobleed_checkpoint`.
8. **Loop Hygiene**: Never repeat an identical failing tool call 3+ times; change approach.
