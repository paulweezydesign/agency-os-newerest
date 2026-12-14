import type { GateAction, GateConnection, GateOutcome } from "./gate-display";

const TONE_CLASS: Record<GateOutcome["tone"], string> = {
  success: "border-teal-800 bg-teal-50 text-teal-900",
  failure: "border-red-200 bg-red-50 text-red-700",
  attention: "border-amber-200 bg-amber-50 text-amber-950",
  neutral: "border-slate-200 bg-slate-50 text-slate-700",
};

export const VariableNames = ({ names }: { names: string[] }) =>
  names.map((name, index) => (
    <span key={name}>
      {index > 0 ? ", " : null}
      <code className="wrap-anywhere rounded bg-slate-100 px-1 text-slate-800">{name}</code>
    </span>
  ));

export const GateOutcomeView = ({ outcome }: { outcome: GateOutcome }) => (
  <div className={`mt-2 rounded-md border px-3 py-2 text-sm ${TONE_CLASS[outcome.tone]}`}>
    <p className="font-medium">{outcome.title}</p>
    {outcome.reason ? <p className="mt-1">Reason: {outcome.reason}</p> : null}
    {outcome.reference ? (
      <p className="mt-1">
        {outcome.reference.label}:{" "}
        <code className="break-all">{outcome.reference.id}</code>
        {outcome.reference.href ? (
          <>
            {" · "}
            <a
              href={outcome.reference.href}
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              Open Checkout link
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </>
        ) : null}
      </p>
    ) : null}
    {outcome.next ? <p className="mt-1">{outcome.next}</p> : null}
  </div>
);

export const GateConnectionNote = ({
  id,
  connection,
}: {
  id: string;
  connection: GateConnection;
}) =>
  connection.kind === "not-connected" || connection.kind === "unusable" ? (
    <p
      id={id}
      className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950"
    >
      {connection.text}
      {connection.kind === "not-connected" ? (
        <>
          {" "}Still to set: <VariableNames names={connection.missing} />.
        </>
      ) : null}
    </p>
  ) : (
    <p id={id} className="mt-2 text-sm text-slate-600">
      {connection.text}
    </p>
  );

export const GateActionSummary = ({ action }: { action: GateAction }) =>
  action.kind === "unresolved" ? (
    <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
      {action.text}
    </p>
  ) : (
    <dl className="mt-2 grid gap-1 text-sm text-slate-700">
      <div>
        <dt className="inline font-medium text-slate-900">To: </dt>
        <dd className="inline break-all">{action.to}</dd>
      </div>
      <div>
        <dt className="inline font-medium text-slate-900">Subject: </dt>
        <dd className="inline">{action.subject}</dd>
      </div>
      <div>
        <dt className="font-medium text-slate-900">Body</dt>
        <dd className="mt-1 whitespace-pre-wrap rounded bg-slate-50 p-2">{action.excerpt}</dd>
      </div>
    </dl>
  );
