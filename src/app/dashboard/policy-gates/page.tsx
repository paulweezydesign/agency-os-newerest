import { historicalGateBlockReason, type PolicyGate } from "@/lib/policy-gates/schemas";
import { createMongoosePolicyGateRepository } from "@/lib/policy-gates/mongoose-policy-gate-repository";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { resolveDashboardAccess } from "@/lib/auth/dashboard-access";
import { getSessionContext } from "@/lib/auth/session-context";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { getPolicyGateService } from "@/lib/policy-gates/get-policy-gate-service";
import { handleListPolicyGates } from "@/lib/policy-gates/policy-gates-api";
import { PolicyGateDecisionButtons } from "./decision-buttons";
import { describeGateAction, describeGateConnection, describeGateOutcome } from "./gate-display";
import { GateActionSummary, GateConnectionNote, GateOutcomeView } from "./gate-outcome";
import { RequestClientEmailForm } from "./request-client-email-form";

export const dynamic = "force-dynamic";

// Read after "Approve", "Deny" or "Project", so each control says which gate it acts on.
const gateName = (gate: PolicyGate): string => {
  const { subject, to } = gate.payload;
  return [
    gate.actionType,
    gate.dryRun ? "dry run" : undefined,
    typeof subject === "string" ? `"${subject}"` : undefined,
    typeof to === "string" ? `to ${to}` : gate.projectId ? `for project ${gate.projectId}` : undefined,
  ].filter(Boolean).join(" ");
};

const PolicyGatesPage = async ({ searchParams }: { searchParams: Promise<{ gateId?: string }> }) => {
  const authSession = toAuthSession(await auth());
  const context = getSessionContext(authSession);
  const access = resolveDashboardAccess(context);

  if (access.status === "redirect") {
    redirect(access.to);
  }

  const service = await getPolicyGateService();
  const listed = await handleListPolicyGates({
    session: authSession,
    service,
    pendingOnly: false,
  });
  const gates = listed.status === 200 ? listed.body : [];
  const { gateId } = await searchParams;
  if (gateId && listed.status === 200 && !gates.some((gate) => gate.id === gateId)) {
    const selected = await createMongoosePolicyGateRepository().getByTenantAndId(context!.tenantId, gateId);
    if (selected) gates.unshift(selected);
  }
  const pending = gates.filter((gate) => gate.status === "pending");
  const decided = gates.filter((gate) => gate.status !== "pending");

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 px-6 py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
            AgencyOS
          </p>
          <h1 className="mt-2 text-3xl font-semibold text-slate-900">
            Policy gate queue
          </h1>
          <p className="mt-2 text-slate-600">
            Client-facing and money actions wait here until an admin or
            agent-operator approves or denies them.
          </p>
        </div>
        <Link
          href="/dashboard"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
        >
          Dashboard
        </Link>
      </header>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-medium text-slate-900">
          Request a client email
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Queues a <code>client_email</code> gate. Nothing is sent until an
          Agent operator approves it; approving sends the email through Resend.
        </p>
        <GateConnectionNote
          id="request-email-connection"
          connection={describeGateConnection({ actionType: "client_email" })}
        />
        <div className="mt-4">
          <RequestClientEmailForm />
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 id="pending-gates" className="text-lg font-medium text-slate-900">
          Pending ({pending.length})
        </h2>
        {pending.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">No pending gates.</p>
        ) : (
          <ul className="mt-4 grid gap-3" aria-labelledby="pending-gates">
            {pending.map((gate) => {
              const action = describeGateAction(gate);
              return (
                <li
                  key={gate.id}
                  id={`gate-${gate.id}`}
                  tabIndex={-1}
                  className="min-w-0 rounded-md border border-slate-200 px-4 py-3"
                >
                  <h3 className="font-medium text-slate-900">{gate.actionType}{gate.dryRun ? " · dry run, zero sends" : ""}</h3>
                  <p className="mt-1 text-sm text-slate-600">
                    Requested by {gate.requestedBy}
                    {gate.projectId ? ` · project ${gate.projectId}` : ""}
                  </p>
                  {action ? <GateActionSummary action={action} /> : null}
                  <pre className="mt-2 whitespace-pre-wrap wrap-anywhere rounded bg-slate-50 p-2 text-xs text-slate-700">
                    {JSON.stringify(gate.payload, null, 2)}
                  </pre>
                  {historicalGateBlockReason(gate) ? (
                    <p className="mt-3 text-sm text-slate-700" role="status">
                      {historicalGateBlockReason(gate)}
                    </p>
                  ) : (
                    <>
                      <GateConnectionNote
                        id={`gate-${gate.id}-connection`}
                        connection={describeGateConnection(gate)}
                      />
                      <div className="mt-3">
                        <PolicyGateDecisionButtons
                          gateId={gate.id}
                          gateName={gateName(gate)}
                          describedBy={`gate-${gate.id}-connection`}
                        />
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 id="recent-decisions" className="text-lg font-medium text-slate-900">Recent decisions</h2>
        {decided.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">No decisions yet.</p>
        ) : (
          <ul className="mt-4 grid gap-2" aria-labelledby="recent-decisions">
            {decided.map((gate) => {
              const outcome = describeGateOutcome(gate);
              return (
                <li
                  key={gate.id}
                  id={`gate-${gate.id}`}
                  tabIndex={-1}
                  className="min-w-0 rounded-md border border-slate-100 px-3 py-2 text-sm text-slate-700"
                >
                  <p>
                    <span className="font-medium text-slate-900">
                      {gate.actionType}
                    </span>{" "}
                    · {gate.status} by {gate.decidedBy ?? "unknown"}
                    {gate.decidedAt
                      ? ` at ${new Date(gate.decidedAt).toLocaleString()}`
                      : ""}
                    {gate.dryRun ? " · dry run" : ""}
                    {gate.projectId ? (
                      <>
                        {" · "}
                        <Link
                          href={`/dashboard/projects/${encodeURIComponent(gate.projectId)}`}
                          className="text-teal-800 underline"
                        >
                          Project
                          <span className="sr-only">{` of ${gateName(gate)}`}</span>
                        </Link>
                      </>
                    ) : null}
                  </p>
                  <GateOutcomeView outcome={outcome} />
                  {outcome.recoverable ? (
                    <div className="mt-2">
                      <PolicyGateDecisionButtons gateId={gate.id} gateName={gateName(gate)} recovery />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
};

export default PolicyGatesPage;
