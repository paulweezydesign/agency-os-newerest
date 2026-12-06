# Pilot review follow-ups

Status: ready-for-human

Two findings from the review of the operator pilot (pull request #33) that were left open.

**An approval survived a re-score.** An Agent operator could approve a draft, score the lead again, and the page still showed the draft as approved. Saving an assessment now clears the current decision, the same way it already clears an AI suggestion. The saved draft goes back to awaiting review and the earlier decision stays in the history.

**Pilot failures left nothing in the server log.** Every storage failure became "Pilot storage is unavailable" with no record of the cause. The API handler, both pilot pages and the AI draft path now write one `[operator-pilot]` line. It carries messages AgencyOS wrote itself. For a driver or provider error it carries the class, code and HTTP status only, never the message. This is the first server logging in the app, so it uses `console.error` and no logging library.

Verified locally: lint, typecheck, the full test suite and the production build. Seven deliberate breaks of the two fixes were each caught by a test. A browser check on a local dev server, with stand-ins for the database and the model provider, passed nine checks: the re-score message and reset, deciding the same draft again, and a provider failure producing the log line `AI draft request: AI_APICallError status 500` with none of the provider's text. Not verified: a hosted run, and how the lines look in Vercel's log viewer.
