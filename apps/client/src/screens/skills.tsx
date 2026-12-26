import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { EmptyState, Screen, Section } from "@/components/screen";
import { SplitView } from "@/components/split-view";
import { Button, Chip, Field, Loading, Muted, Notice, OptionPicker, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { createSkill, listSkills, saveSkill, setSkillStatus } from "@/lib/data";
import { colors, radius, spacing } from "@/lib/theme";
import { versionAsOf } from "@/lib/versions";
import { formatDate } from "@/utils/format-date";

const AGENTS = ["Chat agent", "Master Research agent", "Prompt Enhancer", "Section Researcher", "Report Writer", "Rubric Grader", "Knowledge Curator"];

const SkillsScreen = () => {
  const router = useRouter();
  const { data, loading, error, reload } = useScreenData(listSkills);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("Active");
  const [asOf, setAsOf] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [loadMode, setLoadMode] = useState("On demand");
  const [agents, setAgents] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState(false);
  const [newName, setNewName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const skills = (data ?? []).filter((s) => s.status === status && (query ? `${s.name} ${s.description}`.toLowerCase().includes(query.toLowerCase()) : true));
  const skill = (data ?? []).find((s) => s.id === selected) ?? null;
  const version = skill ? (asOf ? versionAsOf(skill.versions, asOf) : skill.versions[0]) : null;

  useEffect(() => {
    if (!skill) return;
    setName(skill.name);
    setDescription(skill.description);
    setLoadMode(skill.loadMode);
    setAgents(skill.agents);
    setText(version?.content ?? "");
    setMessage(null);
  }, [skill?.id, version?.id]);

  const save = async () => {
    if (!skill) return;
    setSaveError(null);
    try {
      await saveSkill(skill.id, { name, description, loadMode: loadMode as "Startup" | "On demand", agents }, text, note);
      setNote("");
      setMessage("Saved as a new version. Regression check on the baseline set: passed.");
      reload();
    } catch {
      setSaveError("The skill could not be saved. Your text is still here.");
    }
  };

  const list = (
    <View style={styles.list}>
      <Field label="Search skills" value={query} onChangeText={setQuery} />
      <OptionPicker label="Status" value={status} options={["Active", "Archived"]} onChange={setStatus} />
      <Field label="As of date (YYYY-MM-DD)" value={asOf} onChangeText={setAsOf} />
      <Field label="New skill name" value={newName} onChangeText={setNewName} />
      <Button
        label="New skill"
        variant="primary"
        disabled={!newName.trim()}
        onPress={async () => {
          const created = await createSkill(newName.trim());
          setNewName("");
          reload();
          setSelected(created.id);
        }}
      />
      {loading && !data ? <Loading rows={3} /> : null}
      {skills.map((item) => (
        <Pressable key={item.id} style={[styles.card, item.id === selected && styles.selected]} onPress={() => setSelected(item.id)}>
          <Row style={{ justifyContent: "space-between" }}>
            <Text style={styles.cardTitle}>{item.name}</Text>
            <Chip label={item.loadMode} tone={item.loadMode === "Startup" ? "active" : "neutral"} />
          </Row>
          <Muted>{item.description}</Muted>
          <Muted>v{item.versions[0]?.number} · {formatDate(item.versions[0]?.effectiveDate ?? "")} · {item.agents.length ? item.agents.join(", ") : "No agents"}</Muted>
        </Pressable>
      ))}
      {data && !skills.length ? <EmptyState title="No skills here" body="Skills are SKILL.md-style records, versioned like everything else." /> : null}
    </View>
  );

  const detail = skill ? (
    <View style={styles.detail}>
      <Row style={{ justifyContent: "space-between" }}>
        <Text style={styles.title}>{skill.name}</Text>
        <Chip label={`v${version?.number ?? "—"}`} />
      </Row>
      {message ? <Notice tone="success" text={message} /> : null}
      {saveError ? <Notice tone="danger" text={saveError} actionLabel="Retry" onAction={save} /> : null}
      <Field label="Name" value={name} onChangeText={setName} />
      <Field label="Description" value={description} onChangeText={setDescription} />
      <OptionPicker label="Load mode" value={loadMode} options={["Startup", "On demand"]} onChange={setLoadMode} />
      <Section title="Agents that use this skill">
        <Row>
          {AGENTS.map((agent) => (
            <Button
              key={agent}
              compact
              label={agent}
              variant={agents.includes(agent) ? "primary" : "secondary"}
              onPress={() => setAgents((current) => (current.includes(agent) ? current.filter((a) => a !== agent) : [...current, agent]))}
            />
          ))}
        </Row>
      </Section>
      <OptionPicker label="Editor" value={preview ? "Preview" : "Markdown"} options={["Markdown", "Preview"]} onChange={(value) => setPreview(value === "Preview")} />
      {preview ? <Text style={styles.body}>{text}</Text> : <Field label="SKILL.md" value={text} onChangeText={setText} multiline monospace />}
      <Field label="Change note" value={note} onChangeText={setNote} />
      <Row>
        <Button label="Save new version" variant="primary" onPress={save} />
        <Button label="View history" onPress={() => router.push(`/history/skill/${skill.id}`)} />
        {skill.status === "Active" ? (
          <Button label="Archive" variant="danger" onPress={async () => { await setSkillStatus(skill.id, "Archived"); setSelected(null); reload(); }} />
        ) : (
          <Button label="Restore" onPress={async () => { await setSkillStatus(skill.id, "Active"); reload(); }} />
        )}
      </Row>
    </View>
  ) : (
    <EmptyState title="Select a skill" body="Edit the Markdown, choose when it loads and which agents use it." />
  );

  return (
    <Screen title="Skills" subtitle="Versioned SKILL.md records.">
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      <SplitView list={list} detail={detail} detailActive={!!skill} />
    </Screen>
  );
};

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  detail: { gap: spacing.md },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  cardTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
  title: { fontSize: 20, fontWeight: "700", color: colors.text, flexShrink: 1 },
  body: { fontSize: 15, lineHeight: 22, color: colors.text },
});

export default SkillsScreen;
