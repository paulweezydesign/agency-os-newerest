# 18 — The client portal's wording and error states, before Clients are invited

**What to build:** Make the two portal pages and the design review decision read as if written for a Client: plain words, dollars and dates instead of stored values, and a message whenever a decision or a visit is refused. Do it before the first Client is invited.

**Status:** needs-triage (the polish half of ticket 12; the owner decides when, and the recommendation is at the end)

**Found:** December 14, in ticket 12 (client portal read-through). Moved here on December 19, when the owner approved ticket 12's option 1: its items 1 to 4 block inviting a Client, and its items 5 to 12 become one polish ticket alongside. Every line below was re-read on December 19, after ticket 12's items 3 and 4 were built.

**In the private beta:** cannot happen. No Client is invited (`docs/ship-checklist.md:15`), and no hosted account can have the Client role (`docs/ship-checklist.md:188`). Everything below matters the day Client sign-in is built (later work, `docs/ship-checklist.md:200`; ticket 12, item 2).

**Items.** The ticket 12 item number is in brackets. `page.tsx` is `src/app/(portal)/portal/projects/[projectId]/page.tsx`; `portal/page.tsx` is `src/app/(portal)/portal/page.tsx`; `design-review-actions.tsx` is in the same folder as `page.tsx`.

Wording that speaks to an operator, or raw values
1. (5) The Project page's subtitle reads "Project status and delivery artifacts (no agency operator chrome)." (`page.tsx:69`), a developer's note.
2. (6) Budget is a bare number (`page.tsx:87`, `portal/page.tsx:55`), while Deposit amounts are formatted as dollars (`formatUsd`, `src/app/dashboard/projects/[projectId]/deposit-display.ts:12`, used at `:54`). The Client sees "Budget 12000" above "$5,000.00". Spend is no longer shown (ticket 12, item 4).
3. (7) The artifact kind is the stored code, upper-cased by CSS (`page.tsx:166`). Since ticket 12's item 3 the portal shows only SOWs that were sent, so the label always reads "SOW"; the owner may keep it, drop it, or use the dashboard form's names (`src/app/dashboard/projects/[projectId]/create-artifact-form.tsx:43-45`).
4. (8) The design review status is the stored code (`page.tsx:108`): "pending", "annotated", "approved" or "rejected" (`src/lib/design-reviews/schemas.ts:3-8`), upper-cased by CSS.
5. (9) Timeline dates are the stored strings (`page.tsx:79-80`, `portal/page.tsx:53-54`), such as "2027-01-11", not formatted dates.
6. (10) The design review field has a label and a placeholder that both say "Annotation (optional)" (`design-review-actions.tsx:46`, `:51`), and a decided review shows "Annotation: …" (`page.tsx:136`). "Annotation" is operator vocabulary for "comments".

Error states
7. (11) **Design review decisions have no pending state.** Approve and Reject stay enabled while the request is in flight (`design-review-actions.tsx:57-70`), so a double click sends two decisions, and the second is refused as already decided. If the answer is not JSON (a proxy or platform error page), `response.json()` throws (`:32`) and the Client sees nothing at all. A refused decision shows the API's own text, for example "Forbidden" or "Invalid request" (`:33-35`).
8. (12) **A signed-in Client-role user with no linked Client is sent to the sign-in page with no message.** `resolvePortalAccess` answers `/signin` for them (`src/lib/auth/portal-access.ts:34-37`); the page guard (`src/middleware.ts:94-101`) and each page (`portal/page.tsx:17-19`, `page.tsx:28-30`) redirect there. They are already signed in, and the sign-in page reads no session, so it explains nothing (`src/app/signin/page.tsx`). The pages also send any other answer than 200 from their handler to `/signin` (`page.tsx:45-47`, after a 404 is shown as not found; `portal/page.tsx:27-29`); the handler runs the access check the page has just passed, so that path is reached only if the two checks ever differ.

Also from ticket 12, outside its items 5 to 12, so the owner can triage them here
- (13) A Project with no Deposit shows no Deposit section at all (`src/app/(portal)/portal/projects/[projectId]/portal-deposits.tsx:13`). That is reasonable; the owner decides whether "No deposit requested" should be said.
- (14) The empty states are short: "No projects yet." (`portal/page.tsx:41`), "No design reviews yet." (`page.tsx:96`), "No artifacts yet." (`page.tsx:158`). None tells the Client what to expect or whom to contact. Since ticket 12's item 3, "No artifacts yet." also shows while the agency holds drafts that were not sent.
- (15) Fixed since ticket 12 was written: a portal page that fails now shows AgencyOS's own error page (`src/app/error.tsx`, `src/app/global-error.tsx`). Its ways on are "Go to the dashboard" and "Go to the home page" (`src/app/error.tsx:15-18`). For a Client the page guard turns the first into `/portal`, but the label is an operator's.

**The fix.** Options for the owner:
1. **One pass, when Client sign-in is built (recommended).** Items 1 to 6 are wording and formatting in three files. Item 7 is a pending state that disables both buttons, a message for an answer that is not JSON, and words of AgencyOS's own for each refusal. Item 8 needs a page, or a message on the sign-in page, for a signed-in user with no linked Client; Client sign-in decides what that user is told.
2. Items 1 to 6 now, items 7 and 8 with Client sign-in.

**How to prove it.** Extend the render tests ticket 12 added: Budget reads "$12,000.00" and the dates are formatted (`src/app/(portal)/portal/page.test.ts`, `src/app/(portal)/portal/projects/[projectId]/page.test.ts`). For item 7, a test of `DesignReviewActions` that the buttons are disabled while a decision is in flight, that a 502 answered with an HTML page shows a message, and that "Forbidden" is not shown as it came. For item 8, a test that a Client-role session with no linked Client gets a page that says so. Then sign in locally as the demo Client and walk the two pages; the browser check's portal states (`npm run ui:check -- --only portal`) must stay at 0 findings. Two of them find the design review field by its placeholder and read its "Annotation:" line (`scripts/ui-check/states.mjs:402`, `:405`), so they change with item 6.

**Not in this ticket.** Client sign-in and invitations (ticket 12, item 2). Which artifacts a Client sees, and Spend (ticket 12, items 3 and 4, built December 19). The Stripe payment pages under `src/app/pay/`. The screen-reader and phone check (ticket 14).

## Comments

- December 20: the citations of `src/middleware.ts` (item 8) and of `docs/ship-checklist.md` ("In the private beta") now point at today's lines; both files changed after this ticket was written. Of the other files it cites, only `scripts/ui-check/states.mjs` has changed since, and its cited lines (`:402`, `:405`) still hold.
