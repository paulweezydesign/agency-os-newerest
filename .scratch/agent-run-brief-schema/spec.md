# Agent-run brief schema

Status: ready-for-human

The bounded agent-run path asked the Tech Lead teammate for its brief with a strict structured-output schema that carried `minLength` and `maxLength`. OpenAI's strict mode supports only `pattern` and `format` on strings and rejects a schema with other string keywords, so the first live run would likely have failed at the brief step, after the Task was already committed.

The request now asks for plain strings with the limits stated in each field's description. The run service already validates the result against `briefSchema`, so an empty or over-long brief is still refused and the run still ends as uncertain. The Project Manager's `createTask` tool was not affected: its limits were already sent as descriptions.

The same request shape, plain strings in a strict schema, succeeded live for the pilot's draft suggestions on 2026-12-06 (UTC). This path itself has still never run against the live provider.

Verified locally with intercepted HTTP only: lint, typecheck, the full test suite and the production build.
