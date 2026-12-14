import Link from "next/link";
import { pilotDraftAssistEnabled } from "@/lib/operator-pilot/config";
import { reportPilotFailure } from "@/lib/operator-pilot/report";
import { getPilotStore } from "@/lib/operator-pilot/store";
import { pilotPageAccess } from "./access";
import { NewLeadForm } from "./pilot-forms";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const OperatorPilotPage = async () => {
  const operator = await pilotPageAccess();
  const leads = await getPilotStore().then((store) => store.list(operator.tenantId))
    .catch((cause: unknown) => { reportPilotFailure("lead list page", cause); return null; });
  const rehearsal = process.env.AGENCYOS_OPERATOR_PILOT_REAL_LEADS !== "true";
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-10 text-slate-900 dark:text-slate-100">
      <header>
        <h1 className="text-3xl font-semibold">Operator pilot</h1>
        <p className="mt-2">Track a lead from first inquiry to an approved or declined draft.</p>
        <p className="mt-2 font-medium">{pilotDraftAssistEnabled()
          ? "Email and payments: disconnected. AI draft suggestions: on, for fictional leads only."
          : "Email, payments and agent integrations: disconnected."}</p>
        {rehearsal && <p>Rehearsal mode. Use fictional details only.</p>}
      </header>
      {leads === null ? <p role="alert">Pilot storage is unavailable. Nothing can be saved right now.</p> : <>
        <section aria-labelledby="new-lead">
          <h2 id="new-lead" className="mb-3 text-xl font-semibold">New lead</h2>
          <NewLeadForm />
        </section>
        <section aria-labelledby="saved-leads">
          <h2 id="saved-leads" className="mb-3 text-xl font-semibold">Recent leads</h2>
          {leads.length === 0 ? <p>No saved leads.</p> : <ul className="space-y-3">
            {leads.map((lead) => <li key={lead.id}>
              <Link className="inline-block py-1 font-medium underline underline-offset-4 wrap-anywhere" href={`/dashboard/operator-pilot/${lead.id}`}>{lead.name}</Link>
              <span> · {lead.assessment ? `Score ${lead.assessment.score} · ${lead.assessment.route}` : "Unscored"}</span>
            </li>)}
          </ul>}
          {leads.length === 50 && <p className="mt-3">Showing the 50 most recently updated leads. Older lead links still work.</p>}
        </section>
      </>}
    </main>
  );
};
export default OperatorPilotPage;
