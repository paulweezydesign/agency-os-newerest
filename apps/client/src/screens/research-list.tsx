import { useFocusEffect, useRouter } from "expo-router";
import Head from "expo-router/head";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { ScoreBadge } from "@/components/score-badge";
import { mastraClient } from "@/lib/mastra-client";
import { formatDate } from "@/utils/format-date";
import {
  filterResearchRuns,
  normalizeResearchRuns,
  RESEARCH_WORKFLOW_ID,
  type ResearchRunFilter,
  type ResearchRunListItem,
  type ResearchRunRecord,
} from "@/utils/research-runs";

const FILTERS: Array<{ id: ResearchRunFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "passed", label: "Passed" },
  { id: "stopped", label: "Stopped" },
];

type StartableRun = {
  runId: string;
  start: (params: { inputData: Record<string, any> }) => Promise<unknown>;
};

const ResearchStatus = ({ run }: { run: ResearchRunListItem }) => {
  if (run.kind === "passed") {
    return run.score === undefined ? (
      <Text style={[styles.statusChip, styles.passed]}>Passed</Text>
    ) : (
      <ScoreBadge label="Passed" score={run.score} />
    );
  }

  if (run.kind === "stopped") {
    const label = `Stopped after ${run.maxAttempts} attempts`;
    return run.bestScore === undefined ? (
      <Text style={[styles.statusChip, styles.stopped]}>{label}</Text>
    ) : (
      <ScoreBadge label={`${label} · Best`} score={run.bestScore} />
    );
  }

  const presentation = {
    waiting: { label: "Waiting for answers", style: styles.waiting },
    editing: { label: "Editing brief", style: styles.editing },
    running: { label: run.currentStep ? `Running (${run.currentStep})` : "Running", style: styles.running },
    failed: { label: "Failed", style: styles.failed },
  } as const;
  const status = presentation[run.kind as keyof typeof presentation];
  return <Text style={[styles.statusChip, status.style]}>{status.label}</Text>;
};

const ResearchRow = ({ run, onOpen }: { run: ResearchRunListItem; onOpen: (runId: string) => void }) => {
  const isWeb = Platform.OS === "web";
  const metadata = (
    <>
      <Text style={[styles.metadata, isWeb && styles.dateColumn]}>{formatDate(run.createdAt)}</Text>
      <Text style={[styles.metadata, isWeb && styles.attemptColumn]}>
        Attempt {run.attempt} of {run.maxAttempts}
      </Text>
    </>
  );

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open research run: ${run.prompt}`}
      onPress={() => onOpen(run.runId)}
      style={({ pressed }) => [styles.runRow, isWeb && styles.webRunRow, pressed && styles.pressed]}
    >
      <Text numberOfLines={2} style={[styles.prompt, isWeb && styles.webPrompt]}>
        {run.prompt}
      </Text>
      {isWeb ? metadata : <View style={styles.mobileMetadata}>{metadata}</View>}
      <View style={[styles.statusContainer, isWeb && styles.webStatus]}>{<ResearchStatus run={run} />}</View>
    </Pressable>
  );
};

const SkeletonRows = () => (
  <View accessibilityLabel="Loading research runs" style={styles.skeletonList}>
    {[0, 1, 2, 3].map((row) => (
      <View key={row} style={styles.skeletonRow}>
        <View style={styles.skeletonPrompt} />
        <View style={styles.skeletonMetadata} />
      </View>
    ))}
  </View>
);

const ResearchListScreen = () => {
  const router = useRouter();
  const [runs, setRuns] = useState<ResearchRunListItem[]>([]);
  const [filter, setFilter] = useState<ResearchRunFilter>("all");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const pendingRun = useRef<StartableRun | null>(null);

  const loadRuns = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    else setRefreshing(true);
    setListError(null);

    try {
      const response = await mastraClient.getWorkflow(RESEARCH_WORKFLOW_ID).runs({ limit: 100 });
      setRuns(normalizeResearchRuns(response.runs as ResearchRunRecord[]));
    } catch {
      setListError("Couldn’t load research runs. Check your connection and try again.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void loadRuns(true);
  }, [loadRuns]));

  const visibleRuns = useMemo(() => filterResearchRuns(runs, filter), [filter, runs]);
  const openRun = useCallback((runId: string) => {
    router.push({ pathname: "/research/[runId]", params: { runId } });
  }, [router]);

  const startResearch = async () => {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt || starting) return;

    setStarting(true);
    setStartError(null);
    try {
      const workflow = mastraClient.getWorkflow(RESEARCH_WORKFLOW_ID);
      const run = pendingRun.current ?? (await workflow.createRun());
      pendingRun.current = run;
      await run.start({ inputData: { prompt: trimmedPrompt } });
      pendingRun.current = null;
      openRun(run.runId);
    } catch {
      setStartError("Couldn’t start research. Your prompt is saved; try again.");
    } finally {
      setStarting(false);
    }
  };

  const header = (
    <View style={styles.header}>
      <Text aria-level={1} role="heading" style={styles.title}>Research</Text>
      {!loading && !listError && runs.length === 0 ? (
        <Text style={styles.emptyExplanation}>
          Start with a prompt, answer a few clarifying questions, and let parallel researchers build a graded report.
        </Text>
      ) : null}

      <View style={styles.formCard}>
        <Text style={styles.sectionTitle}>New research</Text>
        <TextInput
          accessibilityLabel="Research prompt"
          editable={!starting}
          multiline
          onChangeText={(value) => {
            setPrompt(value);
            setStartError(null);
            pendingRun.current = null;
          }}
          placeholder="What would you like to research?"
          placeholderTextColor="#737373"
          style={styles.input}
          textAlignVertical="top"
          value={prompt}
        />
        {startError ? <Text accessibilityRole="alert" style={styles.errorText}>{startError}</Text> : null}
        <Pressable
          accessibilityRole="button"
          disabled={!prompt.trim() || starting}
          onPress={() => void startResearch()}
          style={({ pressed }) => [
            styles.startButton,
            (!prompt.trim() || starting) && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          {starting ? <ActivityIndicator color="#ffffff" size="small" /> : null}
          <Text style={styles.startButtonText}>{startError ? "Retry" : "Start research"}</Text>
        </Pressable>
      </View>

      <View style={styles.listHeading}>
        <Text style={styles.sectionTitle}>Research runs</Text>
        <View style={styles.filters}>
          {FILTERS.map((option) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: filter === option.id }}
              key={option.id}
              onPress={() => setFilter(option.id)}
              style={[styles.filter, filter === option.id && styles.selectedFilter]}
            >
              <Text style={[styles.filterText, filter === option.id && styles.selectedFilterText]}>
                {option.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {listError ? (
        <View style={styles.errorBanner}>
          <Text accessibilityRole="alert" style={styles.errorText}>{listError}</Text>
          <Pressable accessibilityRole="button" onPress={() => void loadRuns(runs.length === 0)}>
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  return (
    <>
      <Head><title>Research</title></Head>
      <FlatList
        role="main"
      contentContainerStyle={styles.container}
      data={loading ? [] : visibleRuns}
      keyExtractor={(run) => run.runId}
      ListEmptyComponent={() =>
        loading ? (
          <SkeletonRows />
        ) : !listError ? (
          <Text style={styles.noResults}>
            {runs.length === 0 ? "Your research runs will appear here." : "No runs match this filter."}
          </Text>
        ) : null
      }
      ListHeaderComponent={header}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadRuns()} />}
        renderItem={({ item }) => <ResearchRow onOpen={openRun} run={item} />}
      />
    </>
  );
};

const styles = StyleSheet.create({
  container: {
    alignSelf: "center",
    gap: 12,
    maxWidth: 1120,
    padding: 20,
    paddingBottom: 48,
    width: "100%",
  },
  header: { gap: 16 },
  title: { color: "#171717", fontSize: 30, fontWeight: "700" },
  emptyExplanation: { color: "#525252", fontSize: 16, lineHeight: 24, maxWidth: 720 },
  formCard: {
    backgroundColor: "#ffffff",
    borderColor: "#e5e5e5",
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
    padding: 16,
  },
  sectionTitle: { color: "#171717", fontSize: 18, fontWeight: "600" },
  input: {
    backgroundColor: "#fafafa",
    borderColor: "#d4d4d4",
    borderRadius: 10,
    borderWidth: 1,
    color: "#171717",
    fontSize: 16,
    minHeight: 112,
    padding: 12,
  },
  startButton: {
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: "#2563eb",
    borderRadius: 9,
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 42,
    paddingHorizontal: 16,
  },
  startButtonText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
  listHeading: { gap: 12, paddingTop: 8 },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  filter: {
    backgroundColor: "#f5f5f5",
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  selectedFilter: { backgroundColor: "#171717" },
  filterText: { color: "#525252", fontSize: 14, fontWeight: "500" },
  selectedFilterText: { color: "#ffffff" },
  errorBanner: {
    alignItems: "center",
    backgroundColor: "#fef2f2",
    borderRadius: 10,
    flexDirection: "row",
    gap: 16,
    justifyContent: "space-between",
    padding: 12,
  },
  errorText: { color: "#b91c1c", flexShrink: 1, fontSize: 14 },
  retryText: { color: "#991b1b", fontSize: 14, fontWeight: "700", padding: 4 },
  runRow: {
    backgroundColor: "#ffffff",
    borderColor: "#e5e5e5",
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
    padding: 16,
  },
  webRunRow: { alignItems: "center", flexDirection: "row", gap: 20 },
  prompt: { color: "#171717", flexShrink: 1, fontSize: 16, fontWeight: "600", lineHeight: 22 },
  webPrompt: { flex: 1 },
  mobileMetadata: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  metadata: { color: "#737373", fontSize: 13 },
  dateColumn: { width: 105 },
  attemptColumn: { width: 104 },
  statusContainer: { alignItems: "flex-start" },
  webStatus: { flexShrink: 0, width: 210 },
  statusChip: {
    borderRadius: 6,
    fontSize: 12,
    overflow: "hidden",
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  waiting: { backgroundColor: "#fef3c7", color: "#92400e" },
  editing: { backgroundColor: "#ede9fe", color: "#6d28d9" },
  running: { backgroundColor: "#dbeafe", color: "#1d4ed8" },
  passed: { backgroundColor: "#dcfce7", color: "#166534" },
  stopped: { backgroundColor: "#fee2e2", color: "#991b1b" },
  failed: { backgroundColor: "#fee2e2", color: "#991b1b" },
  noResults: { color: "#737373", fontSize: 15, paddingVertical: 28, textAlign: "center" },
  skeletonList: { gap: 12 },
  skeletonRow: {
    backgroundColor: "#ffffff",
    borderColor: "#e5e5e5",
    borderRadius: 12,
    borderWidth: 1,
    gap: 14,
    padding: 16,
  },
  skeletonPrompt: { backgroundColor: "#e5e5e5", borderRadius: 5, height: 18, width: "72%" },
  skeletonMetadata: { backgroundColor: "#f0f0f0", borderRadius: 5, height: 13, width: "42%" },
});

export default ResearchListScreen;
