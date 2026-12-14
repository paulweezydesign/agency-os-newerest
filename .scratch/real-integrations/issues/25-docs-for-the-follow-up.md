# 25 — Docs for the follow-up fixes (packages 20 to 24)

**What to build:** Bring the docs in line with what packages 20 to 23 (and the operator-side `research:` guard) changed. Each package was told not to edit docs and listed the lines that must change instead; the list, with each package's suggested wording, is in `/tmp/claude-0/s/001571369537/scratchpad/docs-todo.md`. Treat the suggested wording as a draft: check every claim against the code at the current `HEAD` (grep it) before writing it, and fix the wording where the code says otherwise.

**Blocked by:** 21, 22, 23 (committed); 24 runs at the same time and touches no docs

**Status:** done (pull request #39, merged December 12)

**Owns:** `docs/integrations.md`, `docs/webhook-safety.md`, `docs/runbooks.md`, `docs/workflows.md`, `docs/plan.md`, `docs/bounded-agent-run-verification.md`, `CONTEXT.md`, and `README.md` only if something it says is no longer true.

- Apply every item in the list that the code bears out. For an item the code contradicts, write what the code does, and say so in your report.
- `docs/plan.md`: add a progress-log row for the follow-up pull request 39 (2026-12-10): what changed in plain words (the fixes from the bot reviews of pull request 38, the final review's two major findings and seventeen minor ones, Copilot's second review), that CI now runs the MongoDB suites, and that no adapter has made a live call yet.
- Keep each doc's voice: plain, short sentences, the glossary's terms from `CONTEXT.md`, no marketing words. Do not restate the same rule in several docs when one can link to the other.
- `docs/webhook-safety.md`'s focused regression command must still list the right test files after packages 21 and 22 (some files were added, renamed or removed): run it once and report the result.

- [ ] Every item in the list is applied, corrected, or explained in the report
- [ ] Every new or changed sentence was checked against the code (file and line in the report for anything not obvious)
- [ ] The focused regression command in `docs/webhook-safety.md` runs and passes without `MONGODB_TEST_URI`
