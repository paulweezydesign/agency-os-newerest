import { useState } from "react";
import { View } from "react-native";

import { RunCard } from "@/components/records";
import { EmptyState, Screen, Section } from "@/components/screen";
import { Button, Field, Loading, Muted, Notice, OptionPicker } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { createRun, listRuns } from "@/lib/data";
import { useRouter } from "expo-router";

const FILTERS = ["All", "Active", "Passed", "Stopped"] as const;

const ResearchListScreen = () => {
  const router = useRouter();
  const { data, loading, error, reload } = useScreenData(listRuns);
  const [prompt, setPrompt] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const start = async () => {
    if (!prompt.trim()) return;
    setStarting(true);
    setStartError(null);
    try {
      const run = await createRun(prompt.trim());
      router.push(`/research/${run.id}`);
    } catch {
      setStartError("The run could not be started. Your prompt is still here.");
    } finally {
      setStarting(false);
    }
  };

  const runs = (data ?? []).filter((run) => {
    if (filter === "All") return true;
    if (filter === "Active") return ["waiting", "brief", "running"].includes(run.status);
    if (filter === "Passed") return run.status === "passed";
    return run.status === "stopped" || run.status === "failed";
  });
  const waiting = runs.filter((run) => run.status === "waiting");
  const rest = runs.filter((run) => run.status !== "waiting");

  return (
    <Screen title="Research" subtitle="Start a research run and see past runs.">
      <Section title="New research" subtitle="The Enhancer asks questions first, then sections run in parallel and the report is graded.">
        <Field label="Research prompt" value={prompt} onChangeText={setPrompt} multiline placeholder="What do you want to research?" />
        {startError ? <Notice tone="danger" text={startError} actionLabel="Retry" onAction={start} /> : null}
        <Button label={starting ? "Starting…" : "Start research"} variant="primary" onPress={start} disabled={starting || !prompt.trim()} />
      </Section>

      {loading && !data ? <Loading rows={5} /> : null}
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      {data && !data.length ? (
        <EmptyState title="No research runs yet" body="Ask a question above. You will answer a few clarifying questions, then watch sections research in parallel and the report get graded." />
      ) : null}
      {data && data.length ? (
        <Section title="Runs" action={<View style={{ minWidth: 260 }}><OptionPicker value={filter} options={FILTERS} onChange={setFilter} /></View>}>
          {waiting.map((run) => <RunCard key={run.id} run={run} />)}
          {rest.map((run) => <RunCard key={run.id} run={run} />)}
          {!runs.length ? <Muted>No runs match this filter.</Muted> : null}
        </Section>
      ) : null}
    </Screen>
  );
};

export default ResearchListScreen;
