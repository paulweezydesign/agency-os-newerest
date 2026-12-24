import { StyleSheet, View } from "react-native";

import { DocumentCard, RunCard, ThreadCard } from "@/components/records";
import { EmptyState, Screen, Section } from "@/components/screen";
import { Button, Chip, Loading, Notice, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import { getDashboard } from "@/lib/data";
import { budgetState } from "@/lib/workflow";
import { useRouter } from "expo-router";

const DashboardScreen = () => {
  const router = useRouter();
  const { data, loading, error, reload } = useScreenData(getDashboard);

  if (loading && !data) return <Screen title="Dashboard"><Loading rows={6} /></Screen>;
  if (error || !data)
    return <Screen title="Dashboard"><Notice tone="danger" text={error ?? "Dashboard unavailable"} actionLabel="Retry" onAction={reload} /></Screen>;

  const empty = !data.threads.length && !data.runs.length && !data.documents.length;
  const budget = budgetState(data.spend, data.monthlyBudget, data.alertThreshold);
  const attention = data.waitingRuns.length > 0 || data.proposalCount > 0 || budget !== "ok";

  return (
    <Screen
      title="Dashboard"
      subtitle="Recent chats, research runs and library activity."
      actions={
        <Row>
          <Button label="New chat" onPress={() => router.push("/chat/new")} />
          <Button label="New research" variant="primary" onPress={() => router.push("/research")} />
        </Row>
      }
    >
      {empty ? (
        <EmptyState
          title="Start with your documents"
          body="Upload research, briefs and specs to the library. Chat and research answers cite what you put there."
          action={<Button label="Open the library" variant="primary" onPress={() => router.push("/library")} />}
        />
      ) : null}

      {attention ? (
        <Section title="Needs your attention">
          {data.waitingRuns.map((run) => (
            <Notice
              key={run.id}
              tone="active"
              text={`Research is waiting for your answers: ${run.prompt}`}
              actionLabel="Answer questions"
              onAction={() => router.push(`/research/${run.id}`)}
            />
          ))}
          {data.proposalCount > 0 ? (
            <Notice
              text={`${data.proposalCount} Knowledge proposals are waiting for review.`}
              actionLabel="Review proposals"
              onAction={() => router.push("/knowledge?tab=queue")}
            />
          ) : null}
          {budget !== "ok" ? (
            <Notice
              tone={budget === "over" ? "danger" : "warning"}
              text={`Monthly spend is $${data.spend.toFixed(2)} of a $${data.monthlyBudget.toFixed(2)} budget.`}
              actionLabel="Open budgets"
              onAction={() => router.push("/settings")}
            />
          ) : null}
        </Section>
      ) : null}

      <View style={styles.grid}>
        <View style={styles.column}>
          <Section title="Recent chats" action={<Chip label={String(data.threads.length)} />}>
            {data.threads.slice(0, 5).map((thread) => <ThreadCard key={thread.id} thread={thread} />)}
          </Section>
          <Section title="Library activity">
            {data.documents.slice(0, 5).map((document) => <DocumentCard key={document.id} document={document} />)}
          </Section>
        </View>
        <View style={styles.column}>
          <Section title="Research runs">
            {data.runs.slice(0, 5).map((run) => <RunCard key={run.id} run={run} />)}
          </Section>
        </View>
      </View>
    </Screen>
  );
};

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 24, alignItems: "flex-start" },
  column: { flexGrow: 1, flexBasis: 320, gap: 24 },
});

export default DashboardScreen;
