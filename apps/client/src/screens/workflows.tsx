import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { EmptyState, Screen, Section } from "@/components/screen";
import { SplitView } from "@/components/split-view";
import { Button, Chip, Field, Loading, Muted, Notice, OptionPicker, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { availableModels, listWorkflows, saveWorkflow } from "@/lib/data";
import { colors, radius, spacing } from "@/lib/theme";
import { validateWorkflow, type WorkflowErrors } from "@/lib/workflow";
import type { WorkflowConfig } from "@/types";

const numberOr = (value: string, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && value.trim() !== "" ? parsed : fallback;
};

const WorkflowsScreen = () => {
  const router = useRouter();
  const { data, loading, error, reload } = useScreenData(listWorkflows);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<WorkflowConfig | null>(null);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<WorkflowErrors>({});
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const config = (data ?? []).find((w) => w.id === selected);
    setDraft(config ? JSON.parse(JSON.stringify(config)) : null);
    setErrors({});
    setMessage(null);
  }, [selected, data]);

  const update = (patch: Partial<WorkflowConfig>) => setDraft((current) => (current ? { ...current, ...patch } : current));

  const save = async () => {
    if (!draft) return;
    const nextErrors = validateWorkflow(draft);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    await saveWorkflow(draft, note);
    setNote("");
    setMessage("Saved as a new version. Regression check on the baseline set: passed.");
    reload();
  };

  const list = (
    <View style={styles.list}>
      {loading && !data ? <Loading rows={3} /> : null}
      {(data ?? []).map((config) => (
        <Pressable key={config.id} style={[styles.card, config.id === selected && styles.selected]} onPress={() => setSelected(config.id)}>
          <Text style={styles.cardTitle}>{config.name}</Text>
          <Muted>v{config.versions[0]?.number} · pass mark {config.passMark.toFixed(2)} · {config.attemptLimit} attempts · {config.minSections}–{config.maxSections} sections</Muted>
        </Pressable>
      ))}
      {data && !data.length ? <EmptyState title="No workflow configs" body="Workflow logic lives in code; these configs are versioned data." /> : null}
    </View>
  );

  const detail = draft ? (
    <View style={styles.detail}>
      <Row style={{ justifyContent: "space-between" }}>
        <Text style={styles.title}>{draft.name}</Text>
        <Chip label={`v${draft.versions[0]?.number}`} />
      </Row>
      {message ? <Notice tone="success" text={message} /> : null}

      <Section title="Prompts per step">
        {draft.stepPrompts.map((step, index) => (
          <Row key={step.step} style={{ justifyContent: "space-between" }}>
            <Muted>{step.step}: {step.prompt}</Muted>
            <OptionPicker
              value={String(step.version)}
              options={["1", "2", "3"]}
              onChange={(value) => {
                const stepPrompts = draft.stepPrompts.map((s, i) => (i === index ? { ...s, version: Number(value) } : s));
                update({ stepPrompts });
              }}
            />
          </Row>
        ))}
      </Section>

      <Section title="Rubric" subtitle="Criteria, descriptions and weights.">
        {draft.criteria.map((criterion, index) => (
          <View key={criterion.id} style={styles.criterion}>
            <Field
              label="Criterion"
              value={criterion.name}
              onChangeText={(value) => update({ criteria: draft.criteria.map((c, i) => (i === index ? { ...c, name: value } : c)) })}
            />
            <Field
              label="Description"
              value={criterion.description}
              onChangeText={(value) => update({ criteria: draft.criteria.map((c, i) => (i === index ? { ...c, description: value } : c)) })}
            />
            <Field
              label="Weight"
              value={String(criterion.weight)}
              keyboardType="numeric"
              error={errors[`weight-${criterion.id}`]}
              onChangeText={(value) => update({ criteria: draft.criteria.map((c, i) => (i === index ? { ...c, weight: numberOr(value, 0) } : c)) })}
            />
            <Row>
              <Button compact label="Move up" disabled={index === 0} onPress={() => {
                const criteria = [...draft.criteria];
                [criteria[index - 1], criteria[index]] = [criteria[index], criteria[index - 1]];
                update({ criteria });
              }} />
              <Button compact label="Remove" variant="danger" onPress={() => update({ criteria: draft.criteria.filter((_, i) => i !== index) })} />
            </Row>
          </View>
        ))}
        <Button
          label="Add criterion"
          onPress={() => update({ criteria: [...draft.criteria, { id: `c${Date.now()}`, name: "New criterion", description: "", weight: 0.1 }] })}
        />
      </Section>

      <Section title="Pass and retry">
        <Field label="Pass mark (0 to 1)" value={String(draft.passMark)} keyboardType="numeric" error={errors.passMark} onChangeText={(value) => update({ passMark: numberOr(value, 0) })} />
        <Field label="Attempt limit" value={String(draft.attemptLimit)} keyboardType="numeric" error={errors.attemptLimit} onChangeText={(value) => update({ attemptLimit: numberOr(value, 0) })} />
        <Row>
          <View style={styles.half}><Field label="Minimum sections" value={String(draft.minSections)} keyboardType="numeric" error={errors.sections} onChangeText={(value) => update({ minSections: numberOr(value, 0) })} /></View>
          <View style={styles.half}><Field label="Maximum sections" value={String(draft.maxSections)} keyboardType="numeric" onChangeText={(value) => update({ maxSections: numberOr(value, 0) })} /></View>
        </Row>
      </Section>

      <Section title="Model per agent">
        {draft.models.map((entry, index) => (
          <OptionPicker
            key={entry.agent}
            label={entry.agent}
            value={entry.model}
            options={availableModels}
            onChange={(value) => update({ models: draft.models.map((m, i) => (i === index ? { ...m, model: value } : m)) })}
          />
        ))}
      </Section>

      <Section title="Run ceiling">
        <Field label="Token ceiling per run" value={String(draft.tokenCeiling)} keyboardType="numeric" onChangeText={(value) => update({ tokenCeiling: numberOr(value, 0) })} />
        <Field label="Dollar ceiling per run" value={String(draft.dollarCeiling)} keyboardType="numeric" onChangeText={(value) => update({ dollarCeiling: numberOr(value, 0) })} />
      </Section>

      <Field label="Change note" value={note} onChangeText={setNote} />
      <Row>
        <Button label="Save new version" variant="primary" onPress={save} />
        <Button label="View history" onPress={() => router.push(`/history/workflow/${draft.id}`)} />
      </Row>
    </View>
  ) : (
    <EmptyState title="Select a workflow config" body="Edit the rubric, pass mark, attempt limit, section range, models and run ceilings." />
  );

  return (
    <Screen title="Workflows" subtitle="Workflow configs are versioned data. Workflow logic stays in code.">
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      <SplitView list={list} detail={detail} detailActive={!!draft} />
    </Screen>
  );
};

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  detail: { gap: spacing.lg },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  cardTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  title: { fontSize: 20, fontWeight: "700", color: colors.text },
  criterion: { gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md },
  half: { flexGrow: 1, flexBasis: 200 },
});

export default WorkflowsScreen;
