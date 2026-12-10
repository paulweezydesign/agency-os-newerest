# 18 — Guard test, seed and demo scripts, documentation

**What to build:** The rule is enforced and written down.

**Blocked by:** all other packages (01–17, 19)

**Status:** ready-for-agent

**Owns:** `src/lib/integrations/no-stand-ins.test.ts`, `src/lib/demo/`, `scripts/demo.mjs`, `scripts/seed.mjs`, `docs/adr/0010-*.md`, `docs/integrations.md`, `docs/webhook-safety.md`, `docs/architecture.md`, `docs/plan.md`, `docs/release-v1.md` (the stand-in blocker line), `README.md`, `.env.example`.

- A guard test fails when a non-test source file imports a `*.fake` module or anything under a `testing/` directory, or constructs an in-memory repository.
- `npm run demo` and `npm run seed` today run in-memory scenarios inside the test runner. Make what they do match their names, or rename them.
- Docs that still describe stand-ins: `docs/runbooks.md` (the integration table, the Figma seed key `AbCdEf123`, the Slack mock line), `docs/workflows.md` (Figma "mocked in v1", `npm run demo` in-memory), `docs/architecture.md` (the in-memory paragraph and the data section), `docs/plan.md` (the "what is real today" table and Slice K's stand-in item), `README.md` (the "Where it stands" paragraph), `docs/webhook-safety.md` (routes no longer answer 503 in every runtime).
- The per-service credential requirements and live checks the package reviews found are collected in `/tmp/claude-0/s/001571369537/scratchpad/followups.md`. Use them for `docs/integrations.md`, and check each against the adapter code.
- ADR-0010 records the decision. `docs/integrations.md` says, per service, what it does in AgencyOS, the variables to set, the scopes or permissions the credential needs, the webhook URL and events to subscribe, and how to test the connection.

- [ ] The guard test fails when a stand-in is wired back into a factory (prove it once, then revert)
- [ ] `.env.example` lists every variable in the registry, commented out, with no values
- [ ] `npm run build` passes
