import { Link } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Chip, Muted } from "@/components/ui";
import { ScoreBadge } from "@/components/score-badge";
import { runStatusLabel, runTone } from "@/lib/research";
import { colors, radius, spacing } from "@/lib/theme";
import type { LibraryDocument, ResearchRun, Thread } from "@/types";
import { formatDate } from "@/utils/format-date";

export const cardStyles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.xs,
    backgroundColor: colors.background,
  },
  title: { fontSize: 15, fontWeight: "600", color: colors.text, flexShrink: 1 },
  top: { flexDirection: "row", justifyContent: "space-between", gap: spacing.sm, alignItems: "flex-start", flexWrap: "wrap" },
});

export const RunCard = ({ run }: { run: ResearchRun }) => (
  <Link href={`/research/${run.id}`} asChild>
    <Pressable accessibilityRole="link" style={cardStyles.card}>
      <View style={cardStyles.top}>
        <Text style={cardStyles.title}>{run.prompt}</Text>
        <Chip label={runStatusLabel(run)} tone={runTone(run)} />
      </View>
      <Muted>
        {formatDate(run.startedAt)} · Attempt {run.attempt} of 4
      </Muted>
      {run.attempts.length ? <ScoreBadge label="Best rubric" score={Math.max(...run.attempts.map((a) => a.score))} /> : null}
    </Pressable>
  </Link>
);

export const ThreadCard = ({ thread }: { thread: Thread }) => {
  const last = thread.messages[thread.messages.length - 1];
  return (
    <Link href={`/chat/${thread.id}`} asChild>
      <Pressable accessibilityRole="link" style={cardStyles.card}>
        <Text style={cardStyles.title}>{thread.title}</Text>
        <Muted>{last ? last.text : "No messages yet"}</Muted>
        <Muted>{formatDate(thread.updatedAt)}</Muted>
      </Pressable>
    </Link>
  );
};

export const DocumentCard = ({ document }: { document: LibraryDocument }) => (
  <Link href={`/library/${document.id}`} asChild>
    <Pressable accessibilityRole="link" style={cardStyles.card}>
      <View style={cardStyles.top}>
        <Text style={cardStyles.title}>{document.title}</Text>
        <Chip label={document.type} />
      </View>
      <Muted>
        {document.collection} · v{document.versions[0]?.number ?? 1} · {formatDate(document.updatedAt)}
      </Muted>
      {document.ingestionStep < 5 ? <Chip label={document.ingestionFailed ? "Ingestion failed" : "Ingesting"} tone={document.ingestionFailed ? "danger" : "active"} /> : null}
    </Pressable>
  </Link>
);
