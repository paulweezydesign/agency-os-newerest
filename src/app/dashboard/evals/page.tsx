import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { resolveDashboardAccess } from "@/lib/auth/dashboard-access";
import { getSessionContext } from "@/lib/auth/session-context";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import type { EvalRun } from "@/lib/evals/eval-run-store";
import { withEvalScoreStore } from "@/lib/evals/get-eval-score-store";
import { handleListEvalRuns } from "@/lib/evals/pm-evals-api";
import { RunEvalsButton } from "./run-evals-button";

export const dynamic = "force-dynamic";

const pct = (n: number | null | undefined) => (typeof n === "number" ? `${Math.round(n * 100)}%` : "—");
const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

const LatestRun = ({ run }: { run: EvalRun }) => {
  const { report } = run;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="text-lg font-medium text-slate-900">Latest run</h2>
      <p className="mt-1 text-sm text-slate-600">
        {when(run.createdAt)} on {report.model}. {pct(report.passRate)} of scenarios passed every
        check. Teammate tone {pct(report.teammateTone)}.
      </p>
      <ul className="mt-4 flex flex-col gap-3">
        {report.scenarios.map((s) => {
          const passed = s.passed === s.trials;
          const firstRun = s.runs[0];
          return (
            <li key={s.id} className="rounded-lg border border-slate-200 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium text-slate-900">
                  <span className={passed ? "text-teal-800" : "text-red-700"}>{passed ? "Pass" : "Fail"}</span>{" "}
                  {s.id}
                </p>
                <p className="text-sm text-slate-500">
                  {s.passed}/{s.trials} · tone {pct(s.teammateTone)}
                </p>
              </div>
              <p className="mt-1 text-sm text-slate-600">{s.why}</p>
              {firstRun?.error && <p className="mt-2 text-sm text-red-700">{firstRun.error}</p>}
              {firstRun && firstRun.checks.some((c) => !c.pass) && (
                <ul className="mt-2 list-disc pl-5 text-sm text-red-700">
                  {firstRun.checks
                    .filter((c) => !c.pass)
                    .map((c) => (
                      <li key={c.name} className="wrap-anywhere">
                        {c.name}
                        {c.detail ? `: ${c.detail}` : ""}
                      </li>
                    ))}
                </ul>
              )}
              {firstRun && firstRun.transcript.length > 0 && (
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer text-slate-700">Chat and tool calls</summary>
                  <ol className="mt-2 flex flex-col gap-3">
                    {firstRun.transcript.map((turn, i) => (
                      <li key={i} className="flex flex-col gap-1">
                        <p className="text-slate-900">
                          <span className="font-medium">Operator:</span> {turn.operator}
                        </p>
                        {turn.tools.length > 0 && (
                          <p className="text-slate-500 wrap-anywhere">
                            Tools: {turn.tools.map((t) => `${t.toolName}${t.status === "success" ? "" : " (failed)"}`).join(", ")}
                          </p>
                        )}
                        <p className="whitespace-pre-wrap text-slate-700">
                          <span className="font-medium">Project Manager:</span> {turn.reply || "(no reply)"}
                        </p>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

const EvalsPage = async () => {
  const session = toAuthSession(await auth());
  const access = resolveDashboardAccess(getSessionContext(session));
  if (access.status === "redirect") {
    redirect(access.to);
  }

  const listed = await handleListEvalRuns({ session, scores: withEvalScoreStore });
  const runs = listed.status === 200 ? listed.body.runs : [];
  const [latest] = runs;

  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-8 px-6 py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">AgencyOS</p>
          <h1 className="mt-2 text-3xl font-semibold text-slate-900">Evals</h1>
          <p className="mt-2 text-slate-600">
            Test chats with the Project Manager, scored on what it actually did: finding Projects,
            creating Tasks from a brief without duplicates, and assigning them to the right teammate.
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
        <RunEvalsButton />
      </section>

      {latest ? (
        <LatestRun run={latest} />
      ) : (
        <p className="text-slate-600">No eval runs yet. Run one to see how the Project Manager does.</p>
      )}

      {runs.length > 1 && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-medium text-slate-900">Over time</h2>
          <table className="mt-4 w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 pr-4 font-normal">When</th>
                <th className="py-1 pr-4 font-normal">Model</th>
                <th className="py-1 pr-4 font-normal">Passed</th>
                <th className="py-1 font-normal">Tone</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-t border-slate-100 text-slate-800">
                  <td className="py-2 pr-4">{when(run.createdAt)}</td>
                  <td className="py-2 pr-4">{run.report.model}</td>
                  <td className="py-2 pr-4">{pct(run.report.passRate)}</td>
                  <td className="py-2">{pct(run.report.teammateTone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
};

export default EvalsPage;
