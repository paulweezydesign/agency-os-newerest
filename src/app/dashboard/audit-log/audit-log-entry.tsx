import Link from "next/link";
import type { AgentActionLog } from "@/lib/agent-action-logs/schemas";
import {
  auditClientId,
  describeAuditAction,
  describeAuditSubject,
  formatAuditJson,
} from "./audit-entry-display";

/** The stored time as written, in UTC: "2026-12-14 09:30:05.120 UTC". */
export const formatUtc = (timestamp: string): string => {
  const at = new Date(timestamp);
  return Number.isNaN(at.getTime())
    ? timestamp
    : `${at.toISOString().replace("T", " ").replace("Z", "")} UTC`;
};

export const auditLogHref = (query: { correlationId?: string; before?: string }): string => {
  const params = new URLSearchParams();
  if (query.correlationId) params.set("correlationId", query.correlationId);
  if (query.before) params.set("before", query.before);
  const search = params.toString();
  return search ? `/dashboard/audit-log?${search}` : "/dashboard/audit-log";
};

const linkClass = "inline-block py-1 text-teal-800 underline wrap-anywhere";

const Concerns = ({ entry, clientId }: { entry: AgentActionLog; clientId: string | null }) => (
  <ul className="flex flex-col">
    {clientId ? (
      <li>
        <Link href={`/dashboard/clients/${encodeURIComponent(clientId)}`} className={linkClass}>
          Client {clientId}
        </Link>
      </li>
    ) : null}
    {entry.projectId ? (
      <li>
        <Link href={`/dashboard/projects/${encodeURIComponent(entry.projectId)}`} className={linkClass}>
          Project {entry.projectId}
        </Link>
      </li>
    ) : null}
    {/* A Task has no page of its own; its Project's page lists it. */}
    {entry.taskId ? <li className="py-1 wrap-anywhere">Task {entry.taskId}</li> : null}
  </ul>
);

export const AuditLogEntry = ({ entry }: { entry: AgentActionLog }) => {
  const when = formatUtc(entry.timestamp);
  const subject = describeAuditSubject(entry);
  const title = `${describeAuditAction(entry.toolName)}${subject ? `: ${subject}` : ""}`;
  const clientId = auditClientId(entry);
  const concernsRecord = Boolean(clientId || entry.projectId || entry.taskId);

  return (
    <li className="min-w-0 py-4">
      <h3 className="font-medium text-slate-900 wrap-anywhere">{title}</h3>
      <dl className="mt-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 text-sm text-slate-700">
        <dt className="py-1 text-slate-600">Action</dt>
        <dd className="py-1 wrap-anywhere">
          <code>{entry.toolName}</code>
        </dd>
        <dt className="py-1 text-slate-600">When</dt>
        <dd className="py-1">
          <time dateTime={entry.timestamp}>{when}</time>
        </dd>
        <dt className="py-1 text-slate-600">Who</dt>
        <dd className="py-1 wrap-anywhere">{entry.agentName}</dd>
        <dt className="py-1 text-slate-600">Result</dt>
        <dd className={entry.status === "success" ? "py-1" : "py-1 font-medium text-red-700"}>
          {entry.status === "success" ? "Succeeded" : "Failed"}
        </dd>
        {concernsRecord ? (
          <>
            <dt className="py-1 text-slate-600">Concerns</dt>
            <dd>
              <Concerns entry={entry} clientId={clientId} />
            </dd>
          </>
        ) : null}
        <dt className="py-1 text-slate-600">Correlation id</dt>
        <dd>
          <Link href={auditLogHref({ correlationId: entry.correlationId })} className={linkClass}>
            {entry.correlationId}
          </Link>
        </dd>
      </dl>
      <details className="mt-2 min-w-0">
        <summary className="cursor-pointer py-1 text-sm font-medium text-teal-800">
          Input and result<span className="sr-only">{` of ${title} at ${when}`}</span>
        </summary>
        <h4 className="mt-2 text-sm font-medium text-slate-900">Input</h4>
        <pre className="mt-1 whitespace-pre-wrap wrap-anywhere rounded bg-slate-50 p-2 text-xs text-slate-700">
          {formatAuditJson(entry.input)}
        </pre>
        <h4 className="mt-2 text-sm font-medium text-slate-900">Result</h4>
        <pre className="mt-1 whitespace-pre-wrap wrap-anywhere rounded bg-slate-50 p-2 text-xs text-slate-700">
          {formatAuditJson(entry.output)}
        </pre>
      </details>
    </li>
  );
};
