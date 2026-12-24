import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { EmptyState, Screen, Section } from "@/components/screen";
import { Button, Chip, Field, Loading, Meta, Muted, Notice, OptionPicker, ProgressBar, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { availableModels, deleteObservation, getSettings, saveBudget, saveModel, saveObservation } from "@/lib/data";
import { budgetState } from "@/lib/workflow";
import { colors, spacing } from "@/lib/theme";
import { formatDate } from "@/utils/format-date";

const SettingsScreen = () => {
  const router = useRouter();
  const { data, loading, error, reload } = useScreenData(getSettings);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [budget, setBudget] = useState("");
  const [threshold, setThreshold] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setBudget(String(data.monthlyBudget));
    setThreshold(String(data.alertThreshold));
  }, [data?.monthlyBudget, data?.alertThreshold]);

  if (loading && !data) return <Screen title="Settings"><Loading rows={6} /></Screen>;
  if (!data) return <Screen title="Settings"><Notice tone="danger" text={error ?? "Settings unavailable"} actionLabel="Retry" onAction={reload} /></Screen>;

  const observations = data.observations.filter((o) => (query ? o.text.toLowerCase().includes(query.toLowerCase()) : true));
  const state = budgetState(data.spend, data.monthlyBudget, data.alertThreshold);

  return (
    <Screen title="Settings" subtitle="Memory viewer, models and budgets.">
      {message ? <Notice tone="success" text={message} /> : null}
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}

      <Section title="Memory" subtitle="What observational memory has learned about you. Eval runs use a separate memory resource and never appear here.">
        <Field label="Search observations" value={query} onChangeText={setQuery} />
        {observations.map((observation) => (
          <View key={observation.id} style={styles.observation}>
            {editing === observation.id ? (
              <>
                <Field label="Observation" value={text} onChangeText={setText} multiline />
                <Row>
                  <Button label="Save" variant="primary" onPress={async () => { await saveObservation(observation.id, text); setEditing(null); reload(); }} />
                  <Button label="Cancel" onPress={() => setEditing(null)} />
                </Row>
              </>
            ) : (
              <>
                <Text style={styles.body}>{observation.text}</Text>
                <Muted>
                  {formatDate(observation.date)} · from{" "}
                  <Text style={styles.link} onPress={() => router.push(`/chat/${observation.threadId}`)}>this thread</Text>
                </Muted>
                <Row>
                  <Button label="Edit" compact onPress={() => { setEditing(observation.id); setText(observation.text); }} />
                  <Button label="Delete" compact variant="danger" onPress={() => setConfirmDelete(observation.id)} />
                </Row>
                {confirmDelete === observation.id ? (
                  <Notice
                    tone="warning"
                    text="Delete this observation? Agents will no longer use it."
                    actionLabel="Confirm delete"
                    onAction={async () => { await deleteObservation(observation.id); setConfirmDelete(null); reload(); }}
                  />
                ) : null}
              </>
            )}
          </View>
        ))}
        {!observations.length ? <EmptyState title="No observations yet" body="As you chat, background agents compress conversations into observations about how you work." /> : null}
      </Section>

      <Section title="Models" subtitle="The default model for each agent. Per-workflow choices live in Workflows." action={<Button label="Open Workflows" compact onPress={() => router.push("/workflows")} />}>
        {data.models.map((entry) => (
          <OptionPicker
            key={entry.agent}
            label={entry.agent}
            value={entry.model}
            options={availableModels}
            onChange={async (value) => { await saveModel(entry.agent, value); setMessage(`${entry.agent} now uses ${value}.`); reload(); }}
          />
        ))}
      </Section>

      <Section title="Budgets" subtitle="Monthly spend from tracing, and the alert threshold.">
        <Meta label="This month" value={`$${data.spend.toFixed(2)} of $${data.monthlyBudget.toFixed(2)}`} />
        <ProgressBar value={data.spend} max={data.monthlyBudget} tone={state === "over" ? "danger" : state === "warning" ? "warning" : "success"} />
        {state !== "ok" ? <Notice tone={state === "over" ? "danger" : "warning"} text={state === "over" ? "You are over the monthly budget." : "Spend has reached the alert threshold."} /> : null}
        <Row>
          <View style={styles.half}><Field label="Monthly budget ($)" value={budget} keyboardType="numeric" onChangeText={setBudget} /></View>
          <View style={styles.half}><Field label="Alert threshold (0 to 1)" value={threshold} keyboardType="numeric" onChangeText={setThreshold} /></View>
        </Row>
        <Row>
          <Button
            label="Save budget"
            variant="primary"
            onPress={async () => {
              await saveBudget(Number(budget) || data.monthlyBudget, Number(threshold) || data.alertThreshold);
              setMessage("Budget saved.");
              reload();
            }}
          />
          <Button label="Per-run ceilings" onPress={() => router.push("/workflows")} />
        </Row>
      </Section>

      <Section title="Account and connection">
        <Meta label="Signed in as" value={data.user} />
        <Row>
          <Meta label="Agent server" value={data.agentUrl} />
          <Chip label={data.agentHealthy ? "Healthy" : "Not reachable"} tone={data.agentHealthy ? "success" : "warning"} />
        </Row>
        <Muted>Set the agent server with EXPO_PUBLIC_AGENT_URL. All data calls go through it.</Muted>
        <Button label="Sign out" onPress={() => setMessage("Sign-in lands with the agent server's session support.")} />
      </Section>
    </Screen>
  );
};

const styles = StyleSheet.create({
  observation: { gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: spacing.md },
  body: { fontSize: 15, lineHeight: 22, color: colors.text },
  link: { color: colors.accent, textDecorationLine: "underline" },
  half: { flexGrow: 1, flexBasis: 200 },
});

export default SettingsScreen;
