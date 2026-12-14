import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { getAgentActionLogRepository } from "@/lib/agent-action-logs/get-agent-action-log-repository";
import { handleListAuditLog, type AuditLogQuery } from "@/lib/agent-action-logs/audit-log-api";
import { resolveDashboardAccess } from "@/lib/auth/dashboard-access";
import { getSessionContext } from "@/lib/auth/session-context";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { AuditLogEntry, auditLogHref } from "./audit-log-entry";

export const dynamic = "force-dynamic";

const pageLinkClass =
  "inline-flex min-h-10 items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50";

const AuditLogPage = async ({ searchParams }: { searchParams: Promise<AuditLogQuery> }) => {
  const authSession = toAuthSession(await auth());
  const context = getSessionContext(authSession);
  const access = resolveDashboardAccess(context);

  if (access.status === "redirect") {
    redirect(access.to);
  }

  const listed = await handleListAuditLog({
    session: authSession,
    actionLogs: await getAgentActionLogRepository(),
    query: await searchParams,
  });
  const { entries, correlationId, newest, olderCursor } =
    listed.status === 200 ? listed.body : { entries: [], correlationId: undefined, newest: true, olderCursor: null };

  const emptyText = correlationId
    ? "No entries match this correlation id."
    : newest
      ? "No audit entries yet. Writes to Clients, Projects and Tasks, policy gate decisions, the client pipeline and the agents' tools each add one."
      : "No older entries.";

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 px-6 py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
            AgencyOS
          </p>
          <h1 className="mt-2 text-3xl font-semibold text-slate-900">Audit log</h1>
          <p className="mt-2 text-slate-600">
            What operators, agents and approvals did in tenant {context!.tenantId}, newest first.
            Times are in UTC. Nothing here can be changed.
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
        <h2 className="text-lg font-medium text-slate-900">Follow one request</h2>
        <p className="mt-1 text-sm text-slate-600">
          Every entry one request wrote shares its correlation id.
        </p>
        <form method="get" action="/dashboard/audit-log" className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-slate-700">
            Correlation id
            <input
              className="rounded-md border border-slate-300 px-3 py-2"
              name="correlationId"
              type="text"
              defaultValue={correlationId ?? ""}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <button
              className="rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700"
              type="submit"
            >
              Show entries
            </button>
            {correlationId ? (
              <Link href="/dashboard/audit-log" className={pageLinkClass}>
                Show all entries
              </Link>
            ) : null}
          </div>
        </form>
      </section>

      <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 id="audit-entries" className="text-lg font-medium text-slate-900 wrap-anywhere">
          {correlationId ? `Entries for correlation id ${correlationId}` : newest ? "Newest entries" : "Older entries"}
        </h2>
        {entries.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">{emptyText}</p>
        ) : (
          <ol className="mt-2 divide-y divide-slate-100" aria-labelledby="audit-entries">
            {entries.map((entry) => (
              <AuditLogEntry key={entry.id} entry={entry} />
            ))}
          </ol>
        )}
        {!newest || olderCursor ? (
          <nav aria-label="Audit log pages" className="mt-4 flex flex-wrap gap-3">
            {!newest ? (
              <Link href={auditLogHref({ correlationId })} className={pageLinkClass}>
                Newest entries
              </Link>
            ) : null}
            {olderCursor ? (
              <Link href={auditLogHref({ correlationId, before: olderCursor })} className={pageLinkClass}>
                Older entries
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </main>
  );
};

export default AuditLogPage;
