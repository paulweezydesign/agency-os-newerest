---
title: "Operator-requested draft suggestions in the pilot"
---

Status: implemented behind a default-off switch. The first live request succeeded on the hosted pilot Preview on 2026-12-06 (UTC), with a fictional lead.

## Decision

Let an Agent operator ask the Nurture teammate agent for a follow-up draft on one operator-pilot lead. The teammate returns text only. That text becomes a draft when the operator saves it, and the pilot's existing approval records the human decision on that exact saved revision. Nothing is sent to the lead, so no policy gate is dispatched. If sending is ever wired in, the operator's approval is where the policy gate belongs.

The model boundary is the one from [ADR-0008](0008-bounded-synthetic-agent-execution.md): the single approved model, a server-held key, no custom endpoint, no tools, one step, zero retries, bounded output, `store:false`, a 30-second deadline, and admission committed before any model call. Setup and limits are in the [pilot runbook](../operator-pilot.md#optional-ai-draft-suggestions-fictional-leads-only).

## Where this departs from ADR-0008, and why

- **No Project Manager (agent).** The Agent operator assigns the teammate directly. There is one fixed job, nothing to decompose or delegate, and a person present for every request. This is a pilot shortcut. It does not change how teammates are orchestrated elsewhere.
- **Operator-entered input instead of a fixed fixture.** The model receives the lead's name, score, suggested route and the operator's reason. The contact email is never sent. Because that text leaves AgencyOS for a model provider, the switch is unavailable in real-leads mode, and a lead created in that mode is marked on its own record and refused whatever mode is on later.
- **Many requests per lead instead of one run per Project.** Each request is admitted on its own: one in progress per lead, two audit entries each, inside the lead's 50-entry history.
- **No transaction and no replica set.** A pilot lead is one version-checked document. The request and its result are two separate writes to it. A crash between them leaves a request with no result, and the history shows exactly that. Nothing is replayed.
- **Runs wherever the pilot runs.** The pilot's own switch already refuses Vercel Production, so there is no separate protected-Preview assertion. Access is the signed-in operator check.

## Consequences

- Each suggestion is a paid request. The limits bound one request; they are not a spending cap.
- A provider failure, a timeout or a malformed response is recorded as a failed suggestion with no provider text. The operator asks again or writes the draft.
- Model text is untrusted. It is length-checked, stored as plain text, shown in an editable form and never acted on.
- The provider's strict structured output accepts only `pattern` and `format` on strings. The request therefore asks for plain strings, and AgencyOS checks the length limits on the response.
- Lifting the fictional-only limit needs its own decision on which lead data may go to a model provider.
