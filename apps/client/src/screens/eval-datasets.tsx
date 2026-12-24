import { useState } from "react";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { DataTable } from "@/components/data-table";
import { EmptyState, Screen, Section } from "@/components/screen";
import { SplitView } from "@/components/split-view";
import { Button, Chip, Field, Loading, Muted, Notice, OptionPicker, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { addDatasetItem, createDataset, createExperiment, listDatasets, listExperiments } from "@/lib/data";
import { colors, radius, spacing } from "@/lib/theme";
import { formatDate } from "@/utils/format-date";

const KINDS = ["All", "RAG", "Research", "Grader", "Chat feedback"];
const TARGETS = ["Chat agent", "Research workflow", "Prompt Enhancer", "Rubric Grader"];

const DatasetsScreen = () => {
  const router = useRouter();
  const datasets = useScreenData(listDatasets);
  const experiments = useScreenData(listExperiments);
  const [kind, setKind] = useState("All");
  const [selected, setSelected] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState("RAG");
  const [item, setItem] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [target, setTarget] = useState(TARGETS[0]);
  const [model, setModel] = useState("gpt-5.2");
  const [compare, setCompare] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const all = datasets.data ?? [];
  const list = all.filter((d) => (kind === "All" ? true : d.kind === kind));
  const dataset = all.find((d) => d.id === selected) ?? null;
  const datasetExperiments = (experiments.data ?? []).filter((e) => e.datasetId === selected);

  const refresh = () => {
    datasets.reload();
    experiments.reload();
  };

  const listPane = (
    <View style={styles.list}>
      <OptionPicker label="Kind" value={kind} options={KINDS} onChange={setKind} />
      <Field label="New dataset name" value={newName} onChangeText={setNewName} />
      <OptionPicker label="Kind for the new dataset" value={newKind} options={KINDS.slice(1)} onChange={setNewKind} />
      <Button
        label="New dataset"
        variant="primary"
        disabled={!newName.trim()}
        onPress={async () => {
          const created = await createDataset(newName.trim(), newKind as never);
          setNewName("");
          refresh();
          setSelected(created.id);
        }}
      />
      {datasets.loading && !datasets.data ? <Loading rows={4} /> : null}
      {list.map((item) => (
        <Pressable key={item.id} style={[styles.card, item.id === selected && styles.selected]} onPress={() => { setSelected(item.id); setItem([]); }}>
          <Row style={{ justifyContent: "space-between" }}>
            <Text style={styles.cardTitle}>{item.name}</Text>
            <Chip label={item.kind} />
          </Row>
          <Muted>{item.items.length} items · v{item.versions[0]?.number} · {formatDate(item.versions[0]?.effectiveDate ?? "")}</Muted>
        </Pressable>
      ))}
      {datasets.data && !list.length ? <EmptyState title="No datasets" body="Datasets hold test cases for RAG, research, the grader and chat feedback." /> : null}
    </View>
  );

  const detail = dataset ? (
    <View style={styles.detail}>
      <Row style={{ justifyContent: "space-between" }}>
        <Text style={styles.title}>{dataset.name}</Text>
        <Chip label={`${dataset.kind} · v${dataset.versions[0]?.number}`} />
      </Row>
      {message ? <Notice tone="success" text={message} /> : null}
      <Button label="View history" onPress={() => router.push(`/history/dataset/${dataset.id}`)} />

      <Section title="Items" subtitle="Each change adds a dataset version.">
        {dataset.items.length ? <DataTable columns={dataset.columns} rows={dataset.items} /> : <EmptyState title="Add the first item" />}
        {dataset.columns.map((column, index) => (
          <Field
            key={column}
            label={column}
            value={item[index] ?? ""}
            onChangeText={(value) => setItem((current) => dataset.columns.map((_, i) => (i === index ? value : current[i] ?? "")))}
            multiline
          />
        ))}
        <Field label="Change note" value={note} onChangeText={setNote} />
        <Button
          label="Add item"
          variant="primary"
          disabled={item.filter(Boolean).length < dataset.columns.length}
          onPress={async () => {
            await addDatasetItem(dataset.id, dataset.columns.map((_, i) => item[i] ?? ""), note);
            setItem([]);
            setNote("");
            setMessage("Item added as a new dataset version.");
            refresh();
          }}
        />
      </Section>

      <Section title="Experiments" action={compare.length > 1 ? <Button label={`Compare ${compare.length} runs`} compact variant="primary" onPress={() => router.push(`/evals/experiments/compare?ids=${compare.join(",")}`)} /> : undefined}>
        {datasetExperiments.map((experiment) => (
          <View key={experiment.id} style={styles.card}>
            <Pressable onPress={() => router.push(`/evals/experiments/${experiment.id}`)}>
              <Row style={{ justifyContent: "space-between" }}>
                <Text style={styles.cardTitle}>{experiment.target} · {experiment.model}</Text>
                <Chip label={experiment.status} tone={experiment.status === "Complete" ? "success" : experiment.status === "Failed" ? "danger" : "active"} />
              </Row>
              <Muted>
                {formatDate(experiment.startedAt)} · dataset v{experiment.datasetVersion}
                {experiment.scores.length ? ` · avg ${(experiment.scores.reduce((s, x) => s + x.value, 0) / experiment.scores.length).toFixed(2)}` : ""}
              </Muted>
            </Pressable>
            <Button
              compact
              label={compare.includes(experiment.id) ? "Remove from comparison" : "Add to comparison"}
              onPress={() => setCompare((current) => (current.includes(experiment.id) ? current.filter((id) => id !== experiment.id) : [...current, experiment.id]))}
            />
          </View>
        ))}
        {!datasetExperiments.length ? <Muted>No experiments on this dataset yet.</Muted> : null}
      </Section>

      <Section title="New experiment" subtitle="Runs in the background; results save with the run's version pins.">
        <OptionPicker label="Target" value={target} options={TARGETS} onChange={setTarget} />
        <OptionPicker label="Model" value={model} options={["gpt-5.2", "gpt-5.2-mini"]} onChange={setModel} />
        <Muted>Dataset version {dataset.versions[0]?.number}, current prompt and skill versions.</Muted>
        <Button
          label="Run experiment"
          variant="primary"
          onPress={async () => {
            const experiment = await createExperiment(dataset.id, target, model);
            refresh();
            router.push(`/evals/experiments/${experiment.id}`);
          }}
        />
      </Section>
    </View>
  ) : (
    <EmptyState title="Select a dataset" body="Inspect items, add test cases, and run or compare experiments." />
  );

  return (
    <Screen title="Datasets" subtitle="RAG, research, grader and chat feedback sets.">
      {datasets.error ? <Notice tone="danger" text={datasets.error} actionLabel="Retry" onAction={datasets.reload} /> : null}
      <SplitView list={listPane} detail={detail} detailActive={!!dataset} />
    </Screen>
  );
};

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  detail: { gap: spacing.lg },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  cardTitle: { fontSize: 15, fontWeight: "600", color: colors.text, flexShrink: 1 },
  title: { fontSize: 20, fontWeight: "700", color: colors.text, flexShrink: 1 },
});

export default DatasetsScreen;
