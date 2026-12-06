import Link from "next/link";
import { notFound } from "next/navigation";
import { pilotDraftAssistEnabled } from "@/lib/operator-pilot/config";
import { idSchema, leadView } from "@/lib/operator-pilot/pilot";
import { reportPilotFailure } from "@/lib/operator-pilot/report";
import { getPilotStore } from "@/lib/operator-pilot/store";
import { pilotPageAccess } from "../access";
import { LeadForms } from "../pilot-forms";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PilotLeadPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const operator = await pilotPageAccess();
  const { id } = await params;
  if (!idSchema.safeParse(id).success) notFound();
  const result = await getPilotStore().then(async (store) => ({
    lead: await store.get(operator.tenantId, id),
  })).catch((cause: unknown) => { reportPilotFailure("lead page", cause); return null; });
  if (result && !result.lead) notFound();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-10 text-slate-900 dark:text-slate-100">
      <Link className="self-start underline underline-offset-4" href="/dashboard/operator-pilot">All pilot leads</Link>
      {result?.lead ? <>
        <header>
          <h1 className="break-words text-3xl font-semibold">{result.lead.name}</h1>
          <p className="mt-2 break-words">Contact: {result.lead.email ?? "Not recorded"}</p>
          <p className="mt-1 font-medium">Email disconnected. Approval does not send anything.</p>
        </header>
        <LeadForms key={result.lead.id} initial={leadView(result.lead)} aiDraft={pilotDraftAssistEnabled() && !result.lead.real} />
      </> : <p role="alert">Pilot storage is unavailable. Reload to check this lead.</p>}
    </main>
  );
};
export default PilotLeadPage;
