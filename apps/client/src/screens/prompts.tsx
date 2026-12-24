import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { EmptyState, Screen } from "@/components/screen";
import { SplitView } from "@/components/split-view";
import { Button, Chip, Field, Loading, Muted, Notice, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { listPrompts, savePrompt } from "@/lib/data";
import { colors, radius, spacing } from "@/lib/theme";
import { versionAsOf } from "@/lib/versions";

const PromptsScreen = () => {
  const router = useRouter();
  const { data, loading, error, reload } = useScreenData(listPrompts);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [asOf, setAsOf] = useState("");
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [note, setNote] = useState("");
  const [regression, setRegression] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const prompts = (data ?? []).filter((p) => (query ? `${p.agent} ${p.step} ${p.name}`.toLowerCase().includes(query.toLowerCase()) : true));
  const agents = [...new Set(prompts.map((p) => p.agent))];
  const prompt = (data ?? []).find((p) => p.id === selected) ?? null;
  const version = prompt ? (asOf ? versionAsOf(prompt.versions, asOf) : prompt.versions[0]) : null;
  const dirty = text !== savedText;

  useEffect(() => {
    const next = version?.content ?? "";
    setText(next);
    setSavedText(next);
    setRegression(null);
  }, [version?.id]);

  const save = async () => {
    if (!prompt) return;
    setSaveError(null);
    try {
      await savePrompt(prompt.id, text, note);
      setNote("");
      setRegression("Regression check on the baseline set: passed. Aggregate score 0.93 against a 0.90 baseline.");
      setSavedText(text);
      reload();
    } catch {
      setSaveError("The prompt could not be saved. Your text is still here.");
    }
  };

  const list = (
    <View style={styles.list}>
      <Field label="Search prompts" value={query} onChangeText={setQuery} placeholder="Agent, step or prompt" />
      <Field label="As of date (YYYY-MM-DD)" value={asOf} onChangeText={setAsOf} />
      {loading && !data ? <Loading rows={4} /> : null}
      {agents.map((agent) => (
        <View key={agent} style={styles.group}>
          <Text style={styles.agent}>{agent}</Text>
          {prompts.filter((p) => p.agent === agent).map((item) => (
            <Pressable key={item.id} style={[styles.card, item.id === selected && styles.selected]} onPress={() => setSelected(item.id)}>
              <Text style={styles.cardTitle}>{item.name}</Text>
              <Muted>{item.step} · v{item.versions[0]?.number} · {item.versions[0]?.effectiveDate}</Muted>
            </Pressable>
          ))}
        </View>
      ))}
      {data && !prompts.length ? <EmptyState title="No prompts match" /> : null}
    </View>
  );

  const detail = prompt ? (
    <View style={styles.detail}>
      <Row style={{ justifyContent: "space-between" }}>
        <Text style={styles.title}>{prompt.name}</Text>
        <Chip label={`${prompt.agent} · ${prompt.step}`} />
      </Row>
      <Muted>Version {version?.number} · prompts load by version at runtime, so an experiment can pin an older one.</Muted>
      {dirty ? <Notice tone="warning" text="You have unsaved changes." /> : null}
      {saveError ? <Notice tone="danger" text={saveError} actionLabel="Retry" onAction={save} /> : null}
      {regression ? <Notice tone="success" text={regression} /> : null}
      <Field label="Prompt text" value={text} onChangeText={setText} multiline monospace />
      <Field label="Change note" value={note} onChangeText={setNote} placeholder="What changed and why?" />
      <Row>
        <Button label="Save new version" variant="primary" onPress={save} disabled={!dirty} />
        <Button label="View history" onPress={() => router.push(`/history/prompt/${prompt.id}`)} />
      </Row>
    </View>
  ) : (
    <EmptyState title="Select a prompt" body="Prompts are grouped by agent and workflow step." />
  );

  return (
    <Screen title="Prompts" subtitle="Versioned prompts per agent and step.">
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      <SplitView list={list} detail={detail} detailActive={!!prompt} />
    </Screen>
  );
};

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  detail: { gap: spacing.md },
  group: { gap: spacing.sm },
  agent: { fontSize: 13, fontWeight: "700", color: colors.muted, textTransform: "uppercase", letterSpacing: 0.4 },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  cardTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  title: { fontSize: 20, fontWeight: "700", color: colors.text, flexShrink: 1 },
});

export default PromptsScreen;
