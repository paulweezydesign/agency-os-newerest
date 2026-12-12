# 35 — Recognise a tracker's report of AgencyOS's own push

**What to build:** Stop a tracker's webhook event for a change AgencyOS itself pushed from being applied to the Task as if someone had made that change in the tracker. Found while building ticket 30, by its implementer and reviewer.

**Blocked by:** 30

**Status:** needs-triage

**The defect.** Every push to Linear or Monday.com comes back as a webhook event. The inbound path applies each field that changed in the tracker and differs from the Task, so it cannot tell its own echo from a real change. Usually the echo matches the Task and changes nothing. It does not when the Task has moved on:
1. **Lost save (narrow).** A save S is stored while a push N is running, and S's push gives way to N (ticket 30). If N's echo is applied after S was stored but before the next push reads the Task, the echo writes N's values over S. The next push then sends N's values again, and the Task and the tracker both keep the older value. The window runs from the tracker applying N until the next push reads the Task: the time the tracker's answer takes to arrive plus two storage round trips (finish, then the next claim). The echo has to be sent, delivered, verified, recorded and applied in that time, so it is unlikely, but nothing detects it. The ticket 30 stress check proved it with a deterministic test (`/tmp/claude-0/s/001571369537/scratchpad/s30/src/echo-window.test.ts` while the session's scratch directory lasts).
2. **Late retry (known gap).** Events have no version watermark, so a retried event for an older change can overwrite a newer one (`docs/webhook-safety.md`, known gaps).
3. **Brief flicker.** Two quick saves: the echo of the first arrives after the second is stored and sets the Task back until the echo of the second arrives.
4. **Ignored change (already present before ticket 30).** A change made in the tracker between AgencyOS creating the record and saving its link on the Task is ignored: the webhook finds no Task linked to that record.

**Options, to decide:**
1. **By who made the change.** Connect each tracker with an account used only by AgencyOS (for Linear, an OAuth app that acts as the application, or a dedicated user; for Monday.com, an app or a dedicated user). Store that account's id when the connection is verified, and ignore events made by it. This closes 1 and 3 whatever the timing. It needs the owner to set up those accounts, and a person using that account by hand would be ignored too. Confirm in the documentation which field names the actor in each provider's event (Linear's payload has `actor`; Monday.com's event names a user id).
2. **By version.** Store, per tracker, the record's `updatedAt` from each push's answer, written in the same storage write that finishes the push, and have the inbound path hold or defer an event while a push of that Task to that tracker is live (its claim from ticket 30), then ignore events whose `updatedAt` is not newer than the stored one. This closes 1, 2 and 3 without new accounts, but it is more state and more flow, and it depends on each provider giving a comparable timestamp in both the mutation answer and the event (to confirm for Monday.com).
3. **By value, briefly.** Remember the values last pushed and ignore an event that repeats them within a few minutes. The simplest, but it drops a real change that sets a field back to the pushed value within that time, and it does not close 2.

**Recommendation:** 1 if the owner can give AgencyOS its own accounts, otherwise 2. Either is a change to both inbound apply functions, the verify functions and the stored Task, with live checks against both providers.

**Also to check live (from ticket 30):** the function's maximum duration on the deployment, since a push stopped part-way holds the Task's pushes to that tracker back for 5 minutes, and a push to Linear can take about three minutes while Linear is failing.
