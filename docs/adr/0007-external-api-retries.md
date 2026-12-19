---
title: "External API retries via shared helper"
---

Live vendor HTTP is largely behind in-memory clients in v1. Introduce `withRetry` (`src/lib/http/with-retry.ts`) as the standard timeout + exponential-backoff seam for those adapters. Design-review Figma attach uses it now; Resend/Slack/Stripe/Exa/Linear/Monday/GitHub HTTP ports should call the same helper when wired. Global circuit breakers are deferred until live traffic warrants them; fail-open notifications and sync-log rejects remain the v1 degradation model.

Superseded in part by [ADR-0010](0010-real-integrations-no-stand-ins.md): every adapter is now wired. Each calls `integrationRequest` (`src/lib/integrations/http.ts`), which uses `withRetry` and retries a write only when it carries an idempotency key.
