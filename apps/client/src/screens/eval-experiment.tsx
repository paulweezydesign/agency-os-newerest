import { useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ScoreBadge } from "@/components/score-badge";
import { EmptyState, Screen, Section } from "@/components/screen";
import { Button, Chip, Loading, Meta, Muted, Notice, OptionPicker, ProgressBar, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { getExperiment, listExperiments } from "@/lib/data";
import { regressionLabels } from "@/lib/experiments";
import { colors, radius, spacing } from "@/lib/theme";
import { formatDate } from "@/utils/format-date";

const ExperimentScreen = () => {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data: experiment, loading, error, reload } = useScreenData(() => getExperiment(id), [id]);
  const others = useScreenData(listExperiments);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [belowOnly, setBelowOnly] = useState(false);
  const [showPins, setShowPins] = useState(false);
  const [compareWith, setCompareWith] = useState("");

  if (loading && !experiment) return <Screen title="Experiment"><Loading rows={6} /></Screen>;
  if (!experiment) return <Screen title="Experiment"><EmptyState title="Experiment not found" body={error ?? "It may have been removed."} action={<Button label="Back to datasets" onPress={() => router.push("/evals/datasets")} />} /></Screen>;

  const regressions = regressionLabels(experiment);
  const items = experiment.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => (belowOnly ? item.scores.some((s) => s.value < (s.passMark ?? 0.9)) : true));
  const candidates = (others.data ?? []).filter((e) => e.datasetId === experiment.datasetId && e.id !== experiment.id);

  return (
    <Screen
      title={experiment.datasetName}
      subtitle={`${experiment.target} · ${experiment.model} · ${formatDate(experiment.startedAt)} · dataset v${experiment.datasetVersion}`}
      actions={<Chip label={experiment.status} tone={experiment.status === "Complete" ? "success" : experiment.status === "Failed" ? "danger" : "active"} />}
    >
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      {experiment.status === "Running" ? (
        <Section title="Progress">
          <Muted>{experiment.done} of {experiment.total} items scored. Results fill in as items finish.</Muted>
          <ProgressBar value={experiment.done} max={Math.max(1, experiment.total)} />
        </Section>
      ) : null}

      <Section title="Aggregate scores" subtitle="The rubric pass mark is 0.90.">
        {regressions.length ? (
          <Notice tone="warning" text={`Below the regression baseline (${experiment.baselineScore.toFixed(2)}): ${regressions.join(", ")}.`} />
        ) : null}
        <Row>
          {experiment.scores.map((score) => <ScoreBadge key={score.label} label={score.label} score={score.value} passMark={score.passMark} />)}
        </Row>
        {!experiment.scores.length ? <Muted>No aggregate scores until items finish.</Muted> : null}
      </Section>

      <Section title="Per-item results" action={<View style={{ minWidth: 200 }}><OptionPicker value={belowOnly ? "Below pass mark" : "All items"} options={["All items", "Below pass mark"]} onChange={(value) => setBelowOnly(value === "Below pass mark")} /></View>}>
        {items.map(({ item, index }) => (
          <Pressable key={index} style={styles.card} onPress={() => setExpanded(expanded === index ? null : index)}>
            <Text style={styles.cardTitle}>{item.input}</Text>
            <Row>{item.scores.map((score) => <ScoreBadge key={score.label} label={score.label} score={score.value} passMark={score.passMark} />)}</Row>
            {expanded === index ? (
              <View style={styles.expanded}>
                <Text style={styles.body}>{item.output}</Text>
                {item.reasons.map((reason) => <Muted key={reason}>{reason}</Muted>)}
              </View>
            ) : null}
          </Pressable>
        ))}
        {!items.length ? <Muted>No items to show.</Muted> : null}
      </Section>

      <Section title="Compare" subtitle="Add another run on this dataset to see per-item and aggregate differences.">
        {candidates.length ? (
          <>
            <OptionPicker value={compareWith} options={candidates.map((c) => c.id)} onChange={setCompareWith} />
            <Button
              label="Compare runs"
              variant="primary"
              disabled={!compareWith}
              onPress={() => router.push(`/evals/experiments/compare?ids=${experiment.id},${compareWith}`)}
            />
          </>
        ) : (
          <Muted>No other runs on this dataset yet.</Muted>
        )}
      </Section>

      <Section title="Version pins" action={<Button label={showPins ? "Hide" : "Show"} compact onPress={() => setShowPins(!showPins)} />}>
        {showPins ? experiment.pins.map((pin) => <Meta key={pin.label} label={pin.label} value={pin.value} />) : <Muted>Prompt, skill, rubric and workflow config versions, plus the agent server commit.</Muted>}
      </Section>
    </Screen>
  );
};

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  cardTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  expanded: { gap: spacing.xs },
  body: { fontSize: 15, lineHeight: 22, color: colors.text },
});

export default ExperimentScreen;
