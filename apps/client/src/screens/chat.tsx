import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { ScrollViewInstance } from "react-native";

import { CitationChip } from "@/components/citation-chip";
import { MessageBubble } from "@/components/message-bubble";
import { ScoreBadge } from "@/components/score-badge";
import { useChatStream } from "@/hooks/use-chat-stream";
import type { ChatCitation, ChatMessage, ChatScores, ChatThread } from "@/lib/chat";
import { formatDate } from "@/utils/format-date";

const isWeb = Platform.OS === "web";

type HeaderButtonProps = {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
};

const HeaderButton = ({ label, onPress, primary = false, disabled = false }: HeaderButtonProps) => (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={label}
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => [
      styles.headerButton,
      primary && styles.primaryButton,
      disabled && styles.disabledButton,
      pressed && styles.pressed,
    ]}
  >
    <Text style={[styles.headerButtonText, primary && styles.primaryButtonText]}>{label}</Text>
  </Pressable>
);

type ThreadListProps = {
  threads: ChatThread[];
  currentThreadId: string;
  loading: boolean;
  error?: string;
  onSelect: (threadId: string) => void;
  onNew: () => void;
  onRetry: () => void;
};

const ThreadList = ({
  threads,
  currentThreadId,
  loading,
  error,
  onSelect,
  onNew,
  onRetry,
}: ThreadListProps) => (
  <View style={styles.threadPane} accessibilityLabel="Chat threads">
    <View style={styles.threadHeader}>
      <Text style={styles.threadHeading}>Chats</Text>
      <HeaderButton label="New chat" onPress={onNew} />
    </View>
    {loading ? (
      <View style={styles.centeredState}>
        <ActivityIndicator color="#1f4ed8" />
      </View>
    ) : error ? (
      <View style={styles.threadState}>
        <Text style={styles.errorText}>{error}</Text>
        <HeaderButton label="Retry" onPress={onRetry} />
      </View>
    ) : (
      <ScrollView contentContainerStyle={styles.threadList}>
        {threads.length === 0 ? <Text style={styles.mutedText}>No chats yet.</Text> : null}
        {threads.map((thread) => {
          const selected = thread.id === currentThreadId;
          return (
            <Pressable
              key={thread.id}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Open chat: ${thread.title}`}
              onPress={() => onSelect(thread.id)}
              style={({ pressed }) => [
                styles.threadRow,
                selected && styles.selectedThread,
                pressed && styles.pressed,
              ]}
            >
              <Text numberOfLines={1} style={[styles.threadTitle, selected && styles.selectedThreadTitle]}>
                {thread.title}
              </Text>
              <Text numberOfLines={2} style={styles.threadSnippet}>
                {thread.lastMessage}
              </Text>
              <Text style={styles.threadDate}>{formatDate(thread.updatedAt)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    )}
  </View>
);

const scoreLabels: { key: keyof ChatScores; label: string }[] = [
  { key: "faithfulness", label: "Faithfulness" },
  { key: "contextRelevance", label: "Context relevance" },
  { key: "answerRelevance", label: "Answer relevance" },
];

type MessageFooterProps = {
  message: ChatMessage;
  streaming: boolean;
  onCitation: (citation: ChatCitation) => void;
  onRetry: () => void;
  onRate: (rating: "up" | "down") => void;
};

const MessageFooter = ({ message, streaming, onCitation, onRetry, onRate }: MessageFooterProps) => {
  if (message.role === "user") {
    return message.error ? (
      <View style={styles.userErrorFooter}>
        <Text style={styles.userErrorText}>{message.error}</Text>
        <Pressable accessibilityRole="button" onPress={onRetry}>
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      </View>
    ) : null;
  }

  return (
    <>
      {message.citations.length > 0 ? (
        <View style={styles.footerWrap} accessibilityLabel="Sources">
          {message.citations.map((citation, index) => (
            <CitationChip
              key={citation.id}
              index={index + 1}
              title={citation.documentTitle}
              onPress={() => onCitation(citation)}
            />
          ))}
        </View>
      ) : null}
      {scoreLabels.some(({ key }) => typeof message.scores[key] === "number") ? (
        <View style={styles.footerWrap} accessibilityLabel="Answer scores">
          {scoreLabels.map(({ key, label }) => {
            const score = message.scores[key];
            return typeof score === "number" ? <ScoreBadge key={key} label={label} score={score} /> : null;
          })}
        </View>
      ) : null}
      {message.text && !streaming ? (
        <View style={styles.feedbackArea}>
          <View style={styles.feedbackButtons}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Thumbs up"
              accessibilityState={{ selected: message.feedback === "up" }}
              onPress={() => onRate("up")}
              style={[styles.feedbackButton, message.feedback === "up" && styles.feedbackSelected]}
            >
              <Text>👍</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Thumbs down"
              accessibilityState={{ selected: message.feedback === "down" }}
              disabled={message.feedbackStatus === "saving"}
              onPress={() => onRate("down")}
              style={[styles.feedbackButton, message.feedback === "down" && styles.feedbackSelected]}
            >
              <Text>{message.feedbackStatus === "saving" ? "…" : "👎"}</Text>
            </Pressable>
          </View>
          {message.feedbackStatus === "saved" ? (
            <Text style={styles.feedbackConfirmation}>Saved to Chat feedback.</Text>
          ) : null}
          {message.feedbackStatus === "error" ? (
            <Text style={styles.feedbackError}>Couldn’t save feedback. Tap thumbs down to retry.</Text>
          ) : null}
        </View>
      ) : null}
    </>
  );
};

type CitationDetailProps = {
  citation: ChatCitation;
  onClose: () => void;
};

const CitationDetail = ({ citation, onClose }: CitationDetailProps) => (
  <View style={styles.citationContent} accessibilityLabel={`Source: ${citation.documentTitle}`}>
    <View style={styles.citationHeader}>
      <Text style={styles.citationEyebrow}>Source chunk</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Close source" onPress={onClose}>
        <Text style={styles.closeText}>Close</Text>
      </Pressable>
    </View>
    <Text style={styles.citationTitle}>{citation.documentTitle}</Text>
    <Text style={styles.citationPage}>{citation.pageNumber == null ? "Page not provided" : `Page ${citation.pageNumber}`}</Text>
    <ScrollView style={styles.citationScroll}>
      <Text style={styles.citationText}>{citation.chunkText || "No chunk text was provided."}</Text>
    </ScrollView>
    {citation.documentId ? (
      <Link href={`/library/${citation.documentId}`} style={styles.documentLink}>
        Open document →
      </Link>
    ) : null}
  </View>
);

type ComposerKeyEvent = {
  nativeEvent: { key: string; shiftKey?: boolean };
  preventDefault?: () => void;
};

const ChatScreen = () => {
  const params = useLocalSearchParams<{ threadId?: string | string[] }>();
  const rawThreadId = params.threadId;
  const threadId = Array.isArray(rawThreadId) ? (rawThreadId[0] ?? "new") : (rawThreadId ?? "new");
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [selectedCitation, setSelectedCitation] = useState<ChatCitation>();
  const scrollRef = useRef<ScrollViewInstance>(null);

  const onThreadCreated = useCallback(
    (id: string) => {
      router.replace(`/chat/${id}`);
    },
    [router],
  );
  const {
    messages,
    threads,
    streaming,
    loading,
    threadsLoading,
    threadsError,
    loadError,
    notFound,
    currentTitle,
    sendMessage,
    stop,
    retry,
    rateMessage,
    reload,
  } = useChatStream(threadId, { onThreadCreated });

  const onNew = useCallback(() => {
    setThreadsOpen(false);
    setSelectedCitation(undefined);
    router.push("/chat/new");
  }, [router]);
  const onSelectThread = useCallback(
    (id: string) => {
      setThreadsOpen(false);
      setSelectedCitation(undefined);
      router.push(`/chat/${id}`);
    },
    [router],
  );

  useEffect(() => {
    setSelectedCitation(undefined);
  }, [threadId]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    return () => cancelAnimationFrame(frame);
  }, [messages, streaming]);

  const send = () => {
    const text = draft.trim();
    if (!text || streaming) return;
    setDraft("");
    void sendMessage(text);
  };

  const onComposerKeyPress = (event: ComposerKeyEvent) => {
    if (!isWeb || event.nativeEvent.key !== "Enter" || event.nativeEvent.shiftKey) return;
    event.preventDefault?.();
    send();
  };

  const threadList = (
    <ThreadList
      threads={threads}
      currentThreadId={threadId}
      loading={threadsLoading}
      error={threadsError}
      onSelect={onSelectThread}
      onNew={onNew}
      onRetry={reload}
    />
  );

  return (
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      {isWeb ? threadList : null}
      <View style={styles.conversationPane}>
        <View style={styles.conversationHeader}>
          <View style={styles.conversationTitleGroup}>
            {!isWeb ? (
              <View style={styles.nativeActions}>
                <HeaderButton label="Threads" onPress={() => setThreadsOpen(true)} />
                <HeaderButton label="New chat" onPress={onNew} />
              </View>
            ) : null}
            <Text numberOfLines={1} style={styles.conversationTitle}>
              {currentTitle}
            </Text>
            <Text style={styles.conversationSubtitle}>Answers from your library and Knowledge</Text>
          </View>
        </View>

        {notFound ? (
          <View style={styles.centeredState}>
            <Text style={styles.emptyTitle}>Chat not found</Text>
            <Text style={styles.emptyText}>This thread may have been removed.</Text>
            <Link href="/chat/new" style={styles.documentLink}>
              Start a new chat →
            </Link>
          </View>
        ) : loading ? (
          <View style={styles.centeredState}>
            <ActivityIndicator size="large" color="#1f4ed8" />
            <Text style={styles.mutedText}>Loading conversation…</Text>
          </View>
        ) : loadError ? (
          <View style={styles.centeredState}>
            <Text style={styles.emptyTitle}>Couldn’t load this chat</Text>
            <Text style={styles.errorText}>{loadError}</Text>
            <HeaderButton label="Retry" onPress={reload} />
          </View>
        ) : (
          <>
            <ScrollView
              ref={scrollRef}
              style={styles.messageScroll}
              contentContainerStyle={styles.messageList}
              keyboardShouldPersistTaps="handled"
            >
              {messages.length === 0 ? (
                <View style={styles.emptyConversation}>
                  <Text style={styles.emptyTitle}>What would you like to know?</Text>
                  <Text style={styles.emptyText}>
                    Ask a question. Answers come from your library and Knowledge, with sources when available.
                  </Text>
                </View>
              ) : null}
              {messages.map((message, index) => {
                const isStreamingPlaceholder =
                  streaming && message.role === "assistant" && !message.text && index === messages.length - 1;
                return (
                  <MessageBubble
                    key={message.id}
                    role={message.role}
                    text={message.text}
                    footer={
                      isStreamingPlaceholder ? (
                        <View style={styles.typingIndicator} accessibilityLabel="Assistant is typing">
                          <ActivityIndicator size="small" color="#6b6b66" />
                          <Text style={styles.mutedText}>Searching your knowledge base…</Text>
                        </View>
                      ) : (
                        <MessageFooter
                          message={message}
                          streaming={streaming && index === messages.length - 1}
                          onCitation={setSelectedCitation}
                          onRetry={() => retry(message.id)}
                          onRate={(rating) => void rateMessage(message.id, rating)}
                        />
                      )
                    }
                  />
                );
              })}
            </ScrollView>
            <View style={styles.composer}>
              <TextInput
                accessibilityLabel="Message"
                placeholder="Ask about your library or Knowledge…"
                placeholderTextColor="#858580"
                multiline
                value={draft}
                onChangeText={setDraft}
                onKeyPress={(event) => onComposerKeyPress(event as ComposerKeyEvent)}
                style={styles.input}
              />
              <HeaderButton
                label={streaming ? "Stop" : "Send"}
                primary
                disabled={!streaming && !draft.trim()}
                onPress={streaming ? stop : send}
              />
            </View>
            {isWeb ? <Text style={styles.composerHint}>Enter to send · Shift+Enter for a new line</Text> : null}
          </>
        )}
      </View>

      {isWeb && selectedCitation ? (
        <View style={styles.citationPanel}>
          <CitationDetail citation={selectedCitation} onClose={() => setSelectedCitation(undefined)} />
        </View>
      ) : null}

      {!isWeb ? (
        <>
          <Modal visible={threadsOpen} transparent animationType="fade" onRequestClose={() => setThreadsOpen(false)}>
            <View style={styles.drawerBackdrop}>
              <View style={styles.nativeThreadDrawer}>{threadList}</View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close threads"
                style={styles.backdropDismiss}
                onPress={() => setThreadsOpen(false)}
              />
            </View>
          </Modal>
          <Modal
            visible={selectedCitation != null}
            transparent
            animationType="slide"
            onRequestClose={() => setSelectedCitation(undefined)}
          >
            <View style={styles.sheetBackdrop}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close source"
                style={styles.backdropDismiss}
                onPress={() => setSelectedCitation(undefined)}
              />
              <View style={styles.bottomSheet}>
                {selectedCitation ? (
                  <CitationDetail citation={selectedCitation} onClose={() => setSelectedCitation(undefined)} />
                ) : null}
              </View>
            </View>
          </Modal>
        </>
      ) : null}
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  page: { flex: 1, flexDirection: "row", backgroundColor: "#f7f7f4" },
  threadPane: { width: 300, borderRightWidth: 1, borderRightColor: "#e1e1dc", backgroundColor: "#fbfbf9" },
  threadHeader: {
    minHeight: 72,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "#e1e1dc",
  },
  threadHeading: { fontSize: 18, fontWeight: "700", color: "#20201d" },
  threadList: { padding: 8, gap: 4 },
  threadRow: { padding: 12, borderRadius: 10, gap: 5 },
  selectedThread: { backgroundColor: "#e8edfb" },
  threadTitle: { color: "#33332f", fontSize: 14, fontWeight: "600" },
  selectedThreadTitle: { color: "#173c9d" },
  threadSnippet: { color: "#6d6d67", fontSize: 12, lineHeight: 17 },
  threadDate: { color: "#92928c", fontSize: 11 },
  threadState: { padding: 16, gap: 12, alignItems: "flex-start" },
  conversationPane: { flex: 1, minWidth: 0 },
  conversationHeader: {
    minHeight: 72,
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#e1e1dc",
    backgroundColor: "#ffffff",
  },
  conversationTitleGroup: { gap: 3 },
  conversationTitle: { fontSize: 18, lineHeight: 24, fontWeight: "700", color: "#20201d" },
  conversationSubtitle: { fontSize: 12, color: "#777771" },
  nativeActions: { flexDirection: "row", gap: 8, marginBottom: 8 },
  messageScroll: { flex: 1 },
  messageList: { flexGrow: 1, padding: 22, gap: 16 },
  emptyConversation: { flex: 1, minHeight: 260, alignItems: "center", justifyContent: "center", padding: 24 },
  emptyTitle: { fontSize: 20, fontWeight: "700", color: "#292925", textAlign: "center" },
  emptyText: { maxWidth: 440, marginTop: 8, fontSize: 14, lineHeight: 21, color: "#73736d", textAlign: "center" },
  centeredState: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  mutedText: { color: "#777771", fontSize: 13 },
  errorText: { color: "#b42318", fontSize: 13, lineHeight: 19, textAlign: "center" },
  typingIndicator: { flexDirection: "row", alignItems: "center", gap: 8 },
  footerWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  userErrorFooter: { gap: 6, alignItems: "flex-end" },
  userErrorText: { color: "#fee2e2", fontSize: 12, lineHeight: 17 },
  retryText: { color: "#ffffff", fontSize: 13, fontWeight: "700", textDecorationLine: "underline" },
  feedbackArea: { gap: 4 },
  feedbackButtons: { flexDirection: "row", gap: 2 },
  feedbackButton: { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 6 },
  feedbackSelected: { backgroundColor: "#e8edfb" },
  feedbackConfirmation: { color: "#52705a", fontSize: 11 },
  feedbackError: { color: "#b42318", fontSize: 11, maxWidth: 250 },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 12,
    borderTopWidth: 1,
    borderTopColor: "#e1e1dc",
    backgroundColor: "#ffffff",
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 128,
    paddingHorizontal: 13,
    paddingVertical: 11,
    borderWidth: 1,
    borderColor: "#d8d8d2",
    borderRadius: 10,
    backgroundColor: "#fbfbf9",
    color: "#20201d",
    fontSize: 14,
    lineHeight: 20,
  },
  composerHint: { paddingHorizontal: 18, paddingBottom: 8, backgroundColor: "#ffffff", color: "#92928c", fontSize: 11 },
  headerButton: {
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#d8d8d2",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff",
  },
  primaryButton: { backgroundColor: "#1f4ed8", borderColor: "#1f4ed8" },
  disabledButton: { opacity: 0.45 },
  headerButtonText: { color: "#34342f", fontSize: 13, fontWeight: "600" },
  primaryButtonText: { color: "#ffffff" },
  pressed: { opacity: 0.72 },
  citationPanel: { width: 340, borderLeftWidth: 1, borderLeftColor: "#e1e1dc", backgroundColor: "#ffffff" },
  citationContent: { flex: 1, padding: 18, gap: 12 },
  citationHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  citationEyebrow: { color: "#777771", fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 },
  closeText: { color: "#1f4ed8", fontSize: 13, fontWeight: "600" },
  citationTitle: { color: "#20201d", fontSize: 20, lineHeight: 27, fontWeight: "700" },
  citationPage: { color: "#777771", fontSize: 13 },
  citationScroll: { flex: 1 },
  citationText: { color: "#44443f", fontSize: 14, lineHeight: 23 },
  documentLink: { color: "#1f4ed8", fontSize: 14, fontWeight: "700", paddingVertical: 8 },
  drawerBackdrop: { flex: 1, flexDirection: "row", backgroundColor: "rgba(0, 0, 0, 0.35)" },
  nativeThreadDrawer: { width: 320, maxWidth: "88%" },
  backdropDismiss: { flex: 1 },
  sheetBackdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0, 0, 0, 0.35)" },
  bottomSheet: {
    height: "68%",
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    overflow: "hidden",
  },
});

export default ChatScreen;
