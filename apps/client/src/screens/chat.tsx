import { useEffect, useMemo, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";

import { CitationChip } from "@/components/citation-chip";
import { MessageBubble } from "@/components/message-bubble";
import { ScoreBadge } from "@/components/score-badge";
import { Screen, Section } from "@/components/screen";
import { Button, Loading, Muted, Notice, Row } from "@/components/ui";
import { useChatStream } from "@/hooks/use-chat-stream";
import { useScreenData } from "@/hooks/use-screen-data";
import { createThread, getThread, listThreads } from "@/lib/data";
import { splitAvailable } from "@/components/split-view";
import { colors, radius, spacing } from "@/lib/theme";
import type { Citation } from "@/types";
import { formatDate } from "@/utils/format-date";

const SourceDetail = ({ citation, onClose }: { citation: Citation; onClose: () => void }) => {
  const router = useRouter();
  return (
    <View style={styles.source}>
      <Text style={styles.sourceTitle}>{citation.title}</Text>
      <Muted>Page {citation.page} · Source {citation.index}</Muted>
      <Text style={styles.sourceChunk}>{citation.chunk}</Text>
      <Row>
        <Button label="Open document" variant="primary" onPress={() => { onClose(); router.push(`/library/${citation.docId}`); }} />
        <Button label="Close" onPress={onClose} />
      </Row>
    </View>
  );
};

const ChatScreen = () => {
  const { threadId = "new" } = useLocalSearchParams<{ threadId: string }>();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = splitAvailable(width);
  const [creating, setCreating] = useState(false);
  const [source, setSource] = useState<Citation | null>(null);
  const [draft, setDraft] = useState("");
  const [showThreads, setShowThreads] = useState(false);

  const threads = useScreenData(listThreads);
  const thread = useScreenData(() => (threadId === "new" ? Promise.resolve(null) : getThread(threadId)), [threadId]);
  const initialMessages = useMemo(() => thread.data?.messages ?? [], [thread.data]);
  const { messages, streaming, error, notice, send, stop, retry, feedback } = useChatStream(threadId, initialMessages);

  useEffect(() => {
    if (threadId !== "new" || creating) return;
    setCreating(true);
    void createThread().then((created) => router.replace(`/chat/${created.id}`));
  }, [threadId, creating]);

  const submit = () => {
    void send(draft);
    setDraft("");
  };

  const list = (
    <View style={styles.threadList}>
      <Button label="New chat" variant="primary" onPress={() => router.push("/chat/new")} />
      {threads.loading && !threads.data ? <Loading rows={3} /> : null}
      {threads.data?.map((item) => (
        <Pressable
          key={item.id}
          onPress={() => router.push(`/chat/${item.id}`)}
          style={[styles.threadRow, item.id === threadId && styles.threadRowActive]}
        >
          <Text style={styles.threadTitle} numberOfLines={1}>{item.title}</Text>
          <Muted>{formatDate(item.updatedAt)}</Muted>
        </Pressable>
      ))}
    </View>
  );

  const conversation = (
    <View style={styles.conversation}>
      <ScrollView style={styles.messages} contentContainerStyle={styles.messageContent}>
        {thread.loading && threadId !== "new" ? <Loading rows={3} /> : null}
        {!messages.length && !thread.loading ? (
          <Muted>Ask anything. Answers come from your document library and curated Knowledge pages, with citations.</Muted>
        ) : null}
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            role={message.role}
            text={message.text}
            footer={
              <View style={styles.footer}>
                {message.failed ? (
                  <Notice tone="danger" text="Not sent." actionLabel="Retry" onAction={() => retry(message.text)} />
                ) : null}
                {message.citations.map((citation) => (
                  <CitationChip key={citation.index} index={citation.index} title={citation.title} onPress={() => setSource(citation)} />
                ))}
                <Row>
                  {message.scores.map((score) => (
                    <ScoreBadge key={score.label} label={score.label} score={score.value} passMark={score.passMark} />
                  ))}
                </Row>
                {message.role === "assistant" && message.text ? (
                  <Row>
                    <Button
                      label={message.feedback === "up" ? "👍 Thanks" : "👍"}
                      compact
                      variant={message.feedback === "up" ? "primary" : "ghost"}
                      onPress={() => void feedback(message.id, "up")}
                    />
                    <Button
                      label={message.feedback === "down" ? "👎 Saved" : "👎"}
                      compact
                      variant={message.feedback === "down" ? "primary" : "ghost"}
                      onPress={() => void feedback(message.id, "down")}
                    />
                  </Row>
                ) : null}
              </View>
            }
          />
        ))}
        {streaming ? <Muted>Answering…</Muted> : null}
      </ScrollView>
      <View style={styles.composer}>
        {error ? <Notice tone="danger" text={error} /> : null}
        {notice ? <Notice tone="success" text={notice} /> : null}
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Ask about your documents"
          placeholderTextColor={colors.muted}
          multiline
          accessibilityLabel="Message"
          style={styles.input}
          onKeyPress={(event) => {
            if (Platform.OS === "web") {
              const native = event.nativeEvent as unknown as { key?: string; shiftKey?: boolean };
              if (native.key === "Enter" && !native.shiftKey) {
                event.preventDefault();
                submit();
              }
            }
          }}
        />
        {streaming ? (
          <Button label="Stop" onPress={stop} />
        ) : (
          <Button label="Send" variant="primary" onPress={submit} disabled={!draft.trim()} />
        )}
      </View>
    </View>
  );

  return (
    <View style={styles.root}>
      {wide ? <View style={styles.sidebar}>{list}</View> : null}
      <View style={styles.main}>
        {!wide ? (
          <View style={styles.mobileBar}>
            <Button label={showThreads ? "Hide threads" : "Threads"} compact onPress={() => setShowThreads(!showThreads)} />
            <Button label="New chat" compact onPress={() => router.push("/chat/new")} />
          </View>
        ) : null}
        {!wide && showThreads ? <View style={styles.topBar}>{list}</View> : null}
        {threadId !== "new" && !thread.data && !thread.loading ? (
          <View style={styles.padding}>
            <Notice tone="danger" text="Thread not found." actionLabel="Start a new chat" onAction={() => router.push("/chat/new")} />
          </View>
        ) : (
          conversation
        )}
      </View>
      {source && wide ? <View style={styles.sourcePanel}><SourceDetail citation={source} onClose={() => setSource(null)} /></View> : null}
      {source && !wide ? (
        <Modal transparent animationType="slide" onRequestClose={() => setSource(null)}>
          <Pressable style={styles.scrim} onPress={() => setSource(null)}>
            <View style={styles.sheet}>
              <SourceDetail citation={source} onClose={() => setSource(null)} />
            </View>
          </Pressable>
        </Modal>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: "row", backgroundColor: colors.background },
  sidebar: { width: 280, borderRightWidth: 1, borderRightColor: colors.border, padding: spacing.md },
  main: { flex: 1 },
  padding: { padding: spacing.xl },
  topBar: { maxHeight: 240, borderBottomWidth: 1, borderBottomColor: colors.border, padding: spacing.md },
  mobileBar: { flexDirection: "row", gap: spacing.sm, padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border },
  threadList: { gap: spacing.sm },
  threadRow: { padding: spacing.sm, borderRadius: radius.sm, gap: 2 },
  threadRowActive: { backgroundColor: colors.accentSoft },
  threadTitle: { fontSize: 14, fontWeight: "600", color: colors.text },
  conversation: { flex: 1 },
  messages: { flex: 1 },
  messageContent: { padding: spacing.xl, gap: spacing.md },
  footer: { gap: spacing.xs },
  composer: { padding: spacing.lg, gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    minHeight: 56,
    maxHeight: 140,
    fontSize: 15,
    color: colors.text,
    textAlignVertical: "top",
  },
  source: { gap: spacing.sm },
  sourcePanel: { width: 340, borderLeftWidth: 1, borderLeftColor: colors.border, padding: spacing.lg },
  sourceTitle: { fontSize: 16, fontWeight: "700", color: colors.text },
  sourceChunk: { fontSize: 14, lineHeight: 21, color: colors.text, backgroundColor: colors.surface, padding: spacing.md, borderRadius: radius.md },
  scrim: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.3)" },
  sheet: { backgroundColor: colors.background, padding: spacing.xl, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
});

export default ChatScreen;
