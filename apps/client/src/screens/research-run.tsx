import { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ScoreBadge } from "@/components/score-badge";
import { EmptyState, Screen, Section } from "@/components/screen";
import { Button, Chip, Field, Loading, Meta, Muted, Notice, ProgressBar, Row } from "@/components/ui";
import { usePolling, useScreenData } from "@/hooks/use-screen-data";
import { continueBrief, getRun, restartRun, submitAnswers } from "@/lib/data";
import { bestAttempt, RUN_STEPS, runStatusLabel, runTone } from "@/lib/research";
import { colors, radius, spacing } from "@/lib/theme";
import type { ResearchRun } from "@/types";
import { formatDate } from "@/utils/format-date";

const StepTracker = ({ run }: { run: ResearchRun }) => (
  <View style={styles.steps}>
    {RUN_STEPS.map((step, index) => {
      const done = index < run.step || run.status === "passed";
      const current = index === run.step && run.status !== "passed";
      return (
        <View key={step} style={[styles.step, current && styles.stepCurrent]}>
          <Text style={[styles.stepText, done && styles.stepDone, current && styles.stepCurrentText]}>
            {done ? "✓ " : ""}{index + 1}. {step}
          </Text>
        </View>
      );
    })}
  </View>
);

const ResearchRunScreen = () => {
  const { runId } = useLocalSearchParams<{ runId: string }>();
  const router = useRouter();
  const { data: run, loading, error, reload } = useScreenData(() => getRun(runId ?? ""), [runId]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [brief, setBrief] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showPins, setShowPins] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (run) setBrief(run.enhancedBrief);
  }, [run?.enhancedBrief]);

  usePolling(reload, 3000, run?.status === "running");

  if (loading && !run) return <Screen title="Research run"><Loading rows={6} /></Screen>;
  if (!run) return <Screen title="Research run"><EmptyState title="Run not found" body={error ?? "This run may have been removed."} action={<Button label="Back to research" onPress={() => router.push("/research")} />} /></Screen>;

  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      reload();
    } catch {
      setActionError("That action failed. Your text is still here.");
    } finally {
      setBusy(false);
    }
  };

  const best = run.attempts.length ? bestAttempt(run) : null;

  return (
    <Screen
      title={run.prompt}
      subtitle={`${formatDate(run.startedAt)} · Attempt ${run.attempt} of 4`}
      actions={<Chip label={runStatusLabel(run)} tone={runTone(run)} />}
    >
      {error ? <Notice tone="danger" text="Live updates stopped arriving." actionLabel="Retry" onAction={reload} /> : null}
      {actionError ? <Notice tone="danger" text={actionError} /> : null}
      <StepTracker run={run} />

      {run.status === "waiting" ? (
        <Section title="Answer the Enhancer's questions" subtitle="Your answers resume the workflow. You can leave and come back; what you type stays on this device.">
          {run.questions.map((question, index) => (
            <Field
              key={question}
              label={`${index + 1}. ${question}`}
              value={answers[question] ?? run.answers[question] ?? ""}
              onChangeText={(value) => setAnswers((current) => ({ ...current, [question]: value }))}
              multiline
            />
          ))}
          <Button
            label={busy ? "Submitting…" : "Submit answers"}
            variant="primary"
            disabled={busy}
            onPress={() => act(() => submitAnswers(run.id, Object.fromEntries(run.questions.map((q) => [q, answers[q] ?? run.answers[q] ?? ""]))))}
          />
        </Section>
      ) : null}

      {run.status === "brief" || run.status === "stopped" ? (
        <Section title="Enhanced brief" subtitle="Edit the brief before the research continues.">
          <Field label="Brief" value={brief} onChangeText={setBrief} multiline />
          <Row>
            {run.status === "brief" ? (
              <Button label={busy ? "Continuing…" : "Continue"} variant="primary" disabled={busy} onPress={() => act(() => continueBrief(run.id, brief))} />
            ) : null}
            {run.status === "stopped" ? (
              <>
                <Button label="Restart" variant="primary" disabled={busy} onPress={() => act(() => restartRun(run.id))} />
                <Button label="Edit the brief" disabled={busy} onPress={() => act(() => continueBrief(run.id, brief))} />
              </>
            ) : null}
          </Row>
        </Section>
      ) : null}

      {run.sections.length ? (
        <Section title="Sections" subtitle="Section Researchers run in parallel.">
          {run.sections.map((section) => (
            <Pressable key={section.id} style={styles.card} onPress={() => setExpanded(expanded === section.id ? null : section.id)}>
              <Row style={{ justifyContent: "space-between" }}>
                <Text style={styles.cardTitle}>{section.goal}</Text>
                <Chip label={section.status} tone={section.status === "Done" ? "success" : section.status === "Redo" ? "warning" : section.status === "Researching" ? "active" : "neutral"} />
              </Row>
              <Muted>{section.expectedOutput} · {section.sources.length} sources</Muted>
              {expanded === section.id ? (
                <View style={styles.expanded}>
                  <Text style={styles.bodyText}>{section.findings || "No findings yet."}</Text>
                  {section.sources.map((source) => <Muted key={source}>· {source}</Muted>)}
                </View>
              ) : null}
            </Pressable>
          ))}
        </Section>
      ) : null}

      {run.attempts.length ? (
        <Section title="Attempts" subtitle="The rubric pass mark is 0.90.">
          {run.attempts.map((attempt) => (
            <View key={attempt.number} style={styles.card}>
              <Row style={{ justifyContent: "space-between" }}>
                <Text style={styles.cardTitle}>Attempt {attempt.number}</Text>
                <ScoreBadge label="Rubric" score={attempt.score} />
              </Row>
              {attempt.reasons.map((reason) => <Muted key={reason}>{reason}</Muted>)}
              {attempt.redoneSections.length ? <Muted>Redone sections: {attempt.redoneSections.join(", ")}</Muted> : null}
            </View>
          ))}
        </Section>
      ) : null}

      {run.report ? (
        <Section
          title={run.status === "stopped" ? "Best-scoring draft" : "Report"}
          subtitle={run.savedVersion ? `Passed and saved as version ${run.savedVersion}.` : undefined}
        >
          {best ? <ScoreBadge label="Rubric" score={best.score} /> : null}
          <Text style={styles.bodyText}>{run.report}</Text>
        </Section>
      ) : null}

      <Section title="Cost and version pins">
        <Meta label="Tokens" value={`${run.tokensUsed.toLocaleString()} of ${run.tokenCeiling.toLocaleString()}`} />
        <ProgressBar value={run.tokensUsed} max={run.tokenCeiling} tone={run.tokensUsed > run.tokenCeiling * 0.9 ? "warning" : "active"} />
        <Meta label="Spend" value={`$${run.dollarsUsed.toFixed(2)} of $${run.dollarCeiling.toFixed(2)}`} />
        <ProgressBar value={run.dollarsUsed} max={run.dollarCeiling} tone={run.dollarsUsed > run.dollarCeiling * 0.9 ? "warning" : "active"} />
        <Button label={showPins ? "Hide version pins" : "Show version pins"} compact onPress={() => setShowPins(!showPins)} />
        {showPins ? run.pins.map((pin) => <Meta key={pin.label} label={pin.label} value={pin.value} />) : null}
      </Section>
    </Screen>
  );
};

const styles = StyleSheet.create({
  steps: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  step: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.sm, backgroundColor: colors.surface },
  stepCurrent: { backgroundColor: colors.accentSoft },
  stepText: { fontSize: 13, color: colors.muted },
  stepDone: { color: colors.success },
  stepCurrentText: { color: colors.accent, fontWeight: "700" },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  cardTitle: { fontSize: 15, fontWeight: "600", color: colors.text, flexShrink: 1 },
  expanded: { gap: spacing.xs, paddingTop: spacing.sm },
  bodyText: { fontSize: 15, lineHeight: 22, color: colors.text },
});

export default ResearchRunScreen;
