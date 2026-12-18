"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type State =
  | { kind: "idle" }
  | { kind: "running"; started: number }
  | { kind: "error"; message: string };

/** Starts a Project Manager eval run and reloads the page with its result. */
export const RunEvalsButton = () => {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "idle" });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (state.kind !== "running") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state.kind]);

  const start = async () => {
    setState({ kind: "running", started: Date.now() });
    setNow(Date.now());
    try {
      const response = await fetch("/api/evals/pm", { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setState({ kind: "error", message: body.error ?? `The run failed (${response.status}).` });
        return;
      }
      setState({ kind: "idle" });
      router.refresh();
    } catch {
      setState({ kind: "error", message: "The run lost its connection. Reload to see if it finished." });
    }
  };

  const running = state.kind === "running";
  const seconds = running ? Math.max(0, Math.round((now - state.started) / 1000)) : 0;

  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        onClick={start}
        disabled={running}
        className="inline-flex min-h-10 items-center rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:cursor-wait disabled:opacity-70"
      >
        {running ? "Running evals…" : "Run Project Manager evals"}
      </button>
      <p className="text-sm text-slate-600" role="status" aria-live="polite">
        {running
          ? `Running ${seconds}s. A run usually takes one to two minutes; keep this page open.`
          : state.kind === "error"
            ? state.message
            : "Runs every scenario once on the chat's model, in a sandbox: no real Clients, Projects or Tasks are touched."}
      </p>
    </div>
  );
};
