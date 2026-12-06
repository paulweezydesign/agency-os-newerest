# Pilot AI draft suggestions

Status: ready-for-human

Let the Agent operator of the private operator pilot ask the Nurture teammate agent for a follow-up draft on a scored, fictional lead. The suggestion fills the existing draft form. It is not a draft until the operator saves it, approval stays a separate decision on the saved revision, and nothing is sent. Decision record: `docs/adr/0009-operator-requested-draft-suggestions.md`. Setup and limits: `docs/operator-pilot.md`.

Keep it off by default behind `AGENCYOS_OPERATOR_PILOT_AI_DRAFT=true`, unavailable wherever the pilot is unavailable and whenever `AGENCYOS_OPERATOR_PILOT_REAL_LEADS=true`. Reuse the approved model boundary: `gpt-6-astra` only, a server-held `OPENAI_API_KEY`, no custom endpoint, no tools, one step, zero retries, 1,500 output tokens, `store:false`, a 30-second deadline. Send the lead's name, score, route and the operator's reason. Never send the contact email. The browser may only ask; it cannot supply a prompt, a model or text.

Write the request to the lead's history before the model call and the result after it. A repeated request reads the record and never calls the model again. Allow one request in progress per lead and keep room for both entries inside the 50-entry history. Record a provider failure, a timeout or unusable output as a failed suggestion with no provider text.

Tests use synthetic credentials and intercepted HTTP only. Cover the switch, the configuration checks, the exact request the pinned Mastra and OpenAI code builds, the domain rules, the API with a stand-in model, and the lead page's markup.

Verified locally on 2026-12-02: lint, typecheck, 732 tests (59 opt-in tests skipped) and the production build pass. A browser walk-through on a local dev server passed 48 checks across three configurations (on, on without a key, off) with no accessibility violations found by axe. That run used an in-memory stand-in for the pilot database and answered the one OpenAI request locally, so it proves neither hosted storage nor a live model.

First live request, 2026-12-06 (UTC): on the hosted pilot Preview the Agent operator asked for one suggestion on a fictional lead. The model returned a usable draft, the history recorded the request and the result, and the operator saved it as a draft revision. One request does not establish quality across leads, and the failure paths have not been seen live.

Left for a person: merge the pull request; keep a provider budget limit in place; judge suggestions across more fictional leads before any decision on real lead data.

Found while building, not changed here: the existing bounded agent-run path asks for its Tech Lead brief with a strict schema that carries `minLength` and `maxLength`. OpenAI's structured-output guide lists only `pattern` and `format` as supported string keywords and says an unsupported schema is rejected. That request has never been made live. Fix it before the first live agent run.
