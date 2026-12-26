import { useLocalSearchParams } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { ScoreBadge } from "@/components/score-badge";
import { Screen, Section } from "@/components/screen";
import { DataTable } from "@/components/data-table";
import { Loading, Muted, Notice, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { compareExperiments } from "@/lib/data";
import { formatDelta, scoreDelta } from "@/lib/experiments";
import { colors, spacing } from "@/lib/theme";
import { formatDate } from "@/utils/format-date";

const CompareScreen = () => {
  const { ids = "" } = useLocalSearchParams<{ ids?: string }>();
  const selected = ids.split(",").filter(Boolean);
  const { data, loading, error, reload } = useScreenData(() => compareExperiments(selected), [ids]);

  if (loading && !data) return <Screen title="Compare experiments"><Loading rows={5} /></Screen>;
  if (error || !data) return <Screen title="Compare experiments"><Notice tone="danger" text={error ?? "Nothing to compare"} actionLabel="Retry" onAction={reload} /></Screen>;

  const [base, ...rest] = data;
  const labels = base?.scores.map((s) => s.label) ?? [];

  return (
    <Screen title="Compare experiments" subtitle="Scores per item and in aggregate, with differences from the first run.">
      <Row>
        {data.map((experiment, index) => (
          <View key={experiment.id} style={styles.runHeader}>
            <Text style={styles.runTitle}>{index === 0 ? "Baseline" : `Run ${index + 1}`}: {experiment.model}</Text>
            <Muted>{experiment.target} · {formatDate(experiment.startedAt)} · dataset v{experiment.datasetVersion}</Muted>
          </View>
        ))}
      </Row>

      <Section title="Aggregate">
        <DataTable
          columns={["Scorer", ...data.map((_, i) => (i === 0 ? "Baseline" : `Run ${i + 1}`)), ...rest.map((_, i) => `Δ run ${i + 2}`)]}
          rows={labels.map((label) => [
            label,
            ...data.map((experiment) => experiment.scores.find((s) => s.label === label)?.value.toFixed(2) ?? "—"),
            ...rest.map((experiment) => formatDelta(scoreDelta(experiment.scores, base.scores, label))),
          ])}
        />
      </Section>

      <Section title="Per item">
        {base.items.map((item, index) => (
          <View key={index} style={styles.item}>
            <Text style={styles.input}>{item.input}</Text>
            <Row>
              <ScoreBadge label="Baseline" score={item.scores[0]?.value ?? 0} />
              {rest.map((experiment) => {
                const other = experiment.items[index];
                const delta = other && item.scores[0] ? other.scores[0]?.value - item.scores[0].value : null;
                return <Muted key={experiment.id}>{experiment.model}: {other ? other.scores[0]?.value.toFixed(2) : "—"} ({formatDelta(delta ?? null)})</Muted>;
              })}
            </Row>
            <Muted>{item.output}</Muted>
          </View>
        ))}
      </Section>
    </Screen>
  );
};

const styles = StyleSheet.create({
  runHeader: { gap: spacing.xs, flexGrow: 1, flexBasis: 240 },
  runTitle: { fontSize: 15, fontWeight: "700", color: colors.text },
  item: { gap: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: spacing.md },
  input: { fontSize: 15, fontWeight: "600", color: colors.text },
});

export default CompareScreen;
