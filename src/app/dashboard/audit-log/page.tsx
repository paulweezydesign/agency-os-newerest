import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { handleListAuditLog } from "@/lib/agent-action-logs/audit-log-api";
import { getAgentActionLogRepository } from "@/lib/agent-action-logs/get-agent-action-log-repository";
import { resolveDashboardAccess } from "@/lib/auth/dashboard-access";
import { getSessionContext } from "@/lib/auth/session-context";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import {
  auditSubjectHref,
  describeAuditAction,
  describeAuditSubject,
  formatAuditJson,
} from "./audit-entry-display";

export const dynamic = "force-dynamic";

const AuditLogPage = async ({
  searchParams,
}: {
  searchParams: Promise<{ correlationId?: string }>;
}) => {
  const authSession = toAuthSession(await auth());
  const context = getSessionContext(authSession);
  const access = resolveDashboardAccess(context);

  if (access.status === "redirect") {
    redirect(access.to);
  }

  const { correlationId } = await searchParams;
  const filter = correlationId?.trim() || undefined;
  const listed = await handleListAuditLog({
    session: authSession,
    actionLogs: await getAgentActionLogRepository(),
    correlationId: filter,
  });
  const entries = listed.status === 200 ? listed.body : [];

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 px-6 py-10">
      <header className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
            AgencyOS
          </p>
          <h1 className="mt-2 text-3xl font-semibold text-slate-900">
            Audit log
          </h1>
          <p className="mt-2 text-slate-600">
            {filter
              ? "Every entry that shares one correlation ID, newest first."
              : "The latest 100 actions saved for this tenant, newest first."}
          </p>
        </div>
        <Link
          href="/dashboard"
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
        >
          Dashboard
        </Link>
      </header>

      {filter && (
        <p className="text-sm text-slate-700">
          Showing correlation ID{" "}
          <code className="rounded bg-slate-100 px-1 wrap-anywhere">{filter}</code>
          .{" "}
          <Link href="/dashboard/audit-log" className="text-teal-800 hover:underline">
            Show all entries
          </Link>
        </p>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        {entries.length === 0 ? (
          <p className="text-sm text-slate-600">No audit entries yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {entries.map((entry) => {
              const subject = describeAuditSubject(entry);
              const href = auditSubjectHref(entry);
              return (
                <li key={entry.id} id={`audit-${entry.id}`} className="py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-medium text-slate-900">
                      {describeAuditAction(entry.toolName)}
                      {subject && (
                        <>
                          {": "}
                          {href ? (
                            <Link href={href} className="text-teal-800 wrap-anywhere hover:underline">
                              {subject}
                            </Link>
                          ) : (
                            <span className="wrap-anywhere">{subject}</span>
                          )}
                        </>
                      )}
                    </p>
                    <time dateTime={entry.timestamp} className="text-xs text-slate-500">
                      {new Date(entry.timestamp).toLocaleString()}
                    </time>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {entry.status === "success" ? "Succeeded" : "Failed"} · by{" "}
                    {entry.agentName} · <code>{entry.toolName}</code> · correlation{" "}
                    <Link
                      href={`/dashboard/audit-log?correlationId=${encodeURIComponent(entry.correlationId)}`}
                      className="text-teal-800 wrap-anywhere hover:underline"
                    >
                      {entry.correlationId}
                    </Link>
                  </p>
                  <details className="mt-2 text-xs">
                    <summary className="cursor-pointer text-slate-600">Input and output</summary>
                    <pre className="mt-2 overflow-x-auto rounded bg-slate-50 p-2 text-slate-800">
                      {formatAuditJson({ input: entry.input, output: entry.output })}
                    </pre>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
};

export default AuditLogPage;
