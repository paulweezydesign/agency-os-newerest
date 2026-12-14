# 12 — The client portal is not ready for a first invited Client

**What to build:** Nothing yet. This is the list of what a Client would meet today in the portal (`src/app/(portal)/**`, `src/lib/portal/**`), for the owner to decide what must change before the first Client is invited.

**Status:** needs-triage (the owner chooses which items block inviting a Client; recommendation at the end)

**Found:** December 14, during the private-beta readiness work (client portal read-through).

**In the private beta:** cannot happen. No Client is invited (`docs/ship-checklist.md:14`), and no hosted account can have the Client role (`docs/ship-checklist.md:131`): the portal admits only a Client-role session whose user id maps to a Client through the seed user list (`src/lib/auth/portal-access.ts:30-37`, `src/lib/auth/seed-users.ts:54-55`), and that seed user exists only with local demo sign-in. Everything below matters the day Client sign-in is built.

**Items, each checked in the code.**

Access and data
1. **A portal page load by a Client can create a demo Client.** Once a Client passes the page's access check (`src/app/(portal)/portal/page.tsx:14-19`, `src/app/(portal)/portal/projects/[projectId]/page.tsx:24-29`), `handleListPortalProjects` and `handleGetPortalProject` call `ensureSeedPortalClient` (`src/lib/portal/portal-api.ts:34`, `:60`), which creates a Client named "Acme Co" with a fixed id in the default tenant when it is missing (`src/lib/portal/ensure-seed-client.ts:12-21`). On a real deployment that puts a demo Client in the operator's Client list. It must go before real Clients use the portal. Ticket 07 already covers this, with the fix; it is listed here only so the list is complete.
2. **A Client's identity comes from the seed user list.** `clientId` is looked up from `seedUsers` (`src/lib/auth/seed-users.ts:54-55`; the comment at `src/lib/auth/portal-access.ts:20` says "or JWT later"). There is no invitation, no stored link from a sign-in to a Client, and no way to revoke one. This is the real blocker; the other items are polish.
3. **Every artifact is shown to the Client the moment it is created.** The page lists all artifacts of the Project (`src/lib/portal/portal-api.ts:79-82`, rendered at `src/app/(portal)/portal/projects/[projectId]/page.tsx:159-176`). An artifact has no draft or shared state (`src/lib/project-artifacts/schemas.ts:5-13`), so a draft SOW the operator has not yet sent for approval, or an MVP scaffold meant for the team, is visible in full (`page.tsx:171-173`).
4. **Spend is shown next to Budget.** The Project page shows Budget and Spend (`page.tsx:81-90`) and the list shows both on each row (`src/app/(portal)/portal/page.tsx:52-56`). Whether a Client should see the agency's recorded spend is the owner's call.

Wording that speaks to an operator, or raw values
5. The Project page's subtitle reads "Project status and delivery artifacts (no agency operator chrome)." (`page.tsx:66-68`), a developer note.
6. Budget and Spend are bare numbers (`page.tsx:85`, `:89`; `portal/page.tsx:54-55`), while Deposit amounts are formatted as dollars (`src/app/dashboard/projects/[projectId]/deposit-display.ts:12`, `:54`). The Client sees "Budget 12000" beside "$5,000.00".
7. The artifact kind is the stored code (`page.tsx:168`): "sow" and "mvp_scaffold", shown upper-case as "MVP_SCAFFOLD". The dashboard's form already has readable names ("Project brief", "SOW", "MVP scaffold", `src/app/dashboard/projects/[projectId]/create-artifact-form.tsx:33-35`).
8. The design review status is the stored code (`page.tsx:109-111`): "pending", "annotated", "approved", "rejected".
9. Timeline dates are the stored strings (`page.tsx:77-78`, `portal/page.tsx:53-54`), not formatted dates.
10. The Annotation field has both a label and a placeholder saying "Annotation (optional)" (`src/app/(portal)/portal/projects/[projectId]/design-review-actions.tsx:45-51`); "Annotation" is operator vocabulary for "comments".

Error and empty states
11. **Design review decisions have no pending state.** Approve and Reject stay enabled while the request is in flight (`design-review-actions.tsx:57-70`), so a double click sends two decisions. If the answer is not JSON (a proxy or platform error page), `response.json()` throws (`design-review-actions.tsx:32`) and the Client sees nothing at all. A refused decision shows the API's raw text, for example "Forbidden" or "Invalid request" (`design-review-actions.tsx:33-35`).
12. **A signed-in Client-role user with no mapped Client is sent to the sign-in page with no message.** `resolvePortalAccess` answers `/signin` for them (`src/lib/auth/portal-access.ts:34-36`); the page guard (`src/middleware.ts:39-46`) and each page (`portal/page.tsx:17-19`, `page.tsx:27-29`) redirect there. They are already signed in, and the sign-in page explains nothing. The pages also redirect any non-200 handler answer to `/signin` (`page.tsx:43-45`, `portal/page.tsx:27-29`), but the handler runs the same access check the page just passed, so that path is reached only if the two checks ever differ.
13. **A Project with no Deposit shows no Deposit section at all** (`src/app/(portal)/portal/projects/[projectId]/portal-deposits.tsx:13`). That is reasonable; listed so the owner decides whether "No deposit requested" should be said. The Deposit texts themselves are written for a Client (`portal-deposits.tsx:24-56`).
14. Empty states exist and are short: "No projects yet." (`portal/page.tsx:41`), "No design reviews yet." (`page.tsx:98`), "No artifacts yet." (`page.tsx:160`). None tells the Client what to expect or whom to contact.
15. There is no `error.tsx` under `src/app` (only `src/app/not-found.tsx`), so a database failure on a portal page shows Next.js's default error screen.

Checked and fine: the Project is read in the Client's tenant and refused unless its `clientId` matches (`src/lib/portal/portal-api.ts:70-77`); Deposit requests and design reviews are read only after that check, in the same tenant (`page.tsx:48-55`); the full Project record stays on the server (the page is a Server Component and passes no Project to a client component), so `githubRepo`, `depositTotal` and the credited session ids are not sent to the browser.

**The fix.** Options for the owner:
1. **Block on access and data only (recommended):** items 1-4 before any invite. Item 2 is a feature (Client sign-in and invitations, already later work at `docs/ship-checklist.md:142`); item 3 needs a "shared with the Client" flag on artifacts or a rule that only sent SOWs show; item 1 is fixed by ticket 07; item 4 is small. Items 5-12 as one polish ticket alongside.
2. Fix everything above in one pass when Client sign-in is built.
3. Leave the portal as a local demo and remove it from the build until then.

**How to prove it.** Per item, once chosen. For example: a `portal-api.test.ts` case that a portal read leaves the Client store unchanged (fails today, item 1); a render test of the Project page that a Project with an unshared artifact does not show it (item 3); a render test that Budget reads "$12,000.00" (item 6). Then sign in locally as the demo Client and walk the two pages.

**Not in this ticket.** The Stripe payment pages under `src/app/pay/` and the Deposit link's own behaviour; the screen-reader and phone check (ticket 14).
