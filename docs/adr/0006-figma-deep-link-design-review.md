---
title: "Figma deep-link on design review"
---

Design reviews store an optional **Figma URL** (`file` or `design` path) plus resolved `figmaFileKey` / `figmaFileName`. Attachment validates via a `FigmaClient` seam (in-memory mock in v1; HTTP Files API when `FIGMA_ACCESS_TOKEN` is set). Failures are logged to AgentActionLog and returned as actionable 400s. Asset URL remains supported; when only Figma is provided, the Figma URL doubles as `assetUrl` for the existing open-link UX. Approve/reject is unchanged.

Superseded in part by [ADR-0010](0010-real-integrations-no-stand-ins.md): there is no in-memory mock any more. The HTTP Files API client is the only one, and until `FIGMA_ACCESS_TOKEN` is set, attaching a Figma link is refused with 503 and a message naming the variable.
