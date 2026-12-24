import { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { DiffViewer } from "@/components/diff-viewer";
import { EmptyState, Screen, Section } from "@/components/screen";
import { SplitView } from "@/components/split-view";
import { Button, Chip, Field, Loading, Muted, Notice, OptionPicker, Row } from "@/components/ui";
import { useScreenData } from "@/hooks/use-screen-data";
import {
  approveProposal,
  createPage,
  listPages,
  listProposals,
  rejectProposal,
  savePage,
  setPageStatus,
} from "@/lib/data";
import { colors, radius, spacing } from "@/lib/theme";
import { versionAsOf } from "@/lib/versions";
import { formatDate } from "@/utils/format-date";

const KnowledgeScreen = () => {
  const { tab = "pages" } = useLocalSearchParams<{ tab?: string }>();
  const router = useRouter();
  const [activeTab, setActiveTab] = useState(tab === "queue" ? "Approval queue" : "Pages");
  const pages = useScreenData(listPages);
  const proposals = useScreenData(listProposals);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [asOf, setAsOf] = useState("");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (tab === "queue") setActiveTab("Approval queue");
  }, [tab]);

  const all = pages.data ?? [];
  const list = all.filter((p) => (query ? p.title.toLowerCase().includes(query.toLowerCase()) : true));
  const page = all.find((p) => p.id === selected) ?? null;
  const version = page ? (asOf ? versionAsOf(page.versions, asOf) : page.versions[0]) : null;

  useEffect(() => {
    if (!page) return;
    setTitle(page.title);
    setText(version?.content ?? "");
  }, [selected, version?.id]);

  const openProposal = (proposalId: string) => {
    setSelected(proposalId);
    setActiveTab("Approval queue");
  };

  const refresh = () => {
    pages.reload();
    proposals.reload();
  };

  const listPane = (
    <View style={styles.list}>
      <OptionPicker value={activeTab} options={["Pages", "Approval queue"]} onChange={(value) => { setActiveTab(value); setSelected(null); }} />
      {activeTab === "Pages" ? (
        <>
          <Field label="Search pages" value={query} onChangeText={setQuery} />
          <Field label="As of date (YYYY-MM-DD)" value={asOf} onChangeText={setAsOf} />
          <Field label="New page title" value={newTitle} onChangeText={setNewTitle} placeholder="Add a curated page" />
          <Button
            label="New page"
            variant="primary"
            disabled={!newTitle.trim()}
            onPress={async () => {
              const created = await createPage(newTitle.trim());
              setNewTitle("");
              refresh();
              setSelected(created.id);
              setEditing(true);
            }}
          />
          {pages.loading && !pages.data ? <Loading rows={3} /> : null}
          {list.map((item) => (
            <Pressable key={item.id} style={[styles.card, item.id === selected && styles.selected]} onPress={() => { setSelected(item.id); setEditing(false); }}>
              <Text style={styles.cardTitle}>{item.title}</Text>
              <Muted>{item.category} · v{item.versions[0]?.number} · {formatDate(item.updatedAt)}</Muted>
              <Chip label={item.status} tone={item.status === "Active" ? "success" : "neutral"} />
            </Pressable>
          ))}
          {pages.data && !list.length ? <EmptyState title="No pages yet" body="Curated pages hold agency standards, runbooks, conventions, decisions and lessons learned." /> : null}
        </>
      ) : (
        <>
          {proposals.loading && !proposals.data ? <Loading rows={3} /> : null}
          {(proposals.data ?? []).map((proposal) => (
            <Pressable key={proposal.id} style={[styles.card, proposal.id === selected && styles.selected]} onPress={() => openProposal(proposal.id)}>
              <Text style={styles.cardTitle}>{proposal.pageTitle}</Text>
              <Muted>{proposal.agent} · {formatDate(proposal.createdAt)}</Muted>
              <Muted>Source: {proposal.source}</Muted>
            </Pressable>
          ))}
          {proposals.data && !proposals.data.length ? <EmptyState title="Nothing waiting for review" body="When an agent proposes a Knowledge change, it appears here with a diff." /> : null}
        </>
      )}
    </View>
  );

  const detailPane = activeTab === "Pages" ? (
    page ? (
      <View style={styles.detail}>
        <Row style={{ justifyContent: "space-between" }}>
          <Text style={styles.title}>{page.title}</Text>
          <Chip label={`v${version?.number ?? "—"}`} />
        </Row>
        <Muted>{page.category} · updated {formatDate(page.updatedAt)}</Muted>
        {message ? <Notice tone="success" text={message} /> : null}
        {editing ? (
          <>
            <Field label="Title" value={title} onChangeText={setTitle} />
            <Field label="Page (Markdown)" value={text} onChangeText={setText} multiline monospace />
            <Field label="Change note" value={note} onChangeText={setNote} />
            <Row>
              <Button
                label="Save new version"
                variant="primary"
                onPress={async () => {
                  await savePage(page.id, title, text, note);
                  setNote("");
                  setEditing(false);
                  setMessage("Saved as a new dated version.");
                  refresh();
                }}
              />
              <Button label="Cancel" onPress={() => setEditing(false)} />
            </Row>
          </>
        ) : (
          <>
            <Text style={styles.body}>{version?.content || "This page is empty. Edit it to add content."}</Text>
            <Row>
              <Button label="Edit" variant="primary" onPress={() => setEditing(true)} />
              <Button label="View history" onPress={() => router.push(`/history/knowledge/${page.id}`)} />
              {page.status === "Active" ? (
                <Button label="Archive" variant="danger" onPress={async () => { await setPageStatus(page.id, "Archived"); refresh(); }} />
              ) : (
                <Button label="Restore" onPress={async () => { await setPageStatus(page.id, "Active"); refresh(); }} />
              )}
            </Row>
          </>
        )}
      </View>
    ) : (
      <EmptyState title="Select a page" body="Choose a page to read or edit it." />
    )
  ) : (
    (() => {
      const proposal = (proposals.data ?? []).find((p) => p.id === selected);
      if (!proposal) return <EmptyState title="Select a proposal" body="Review the diff, then approve, edit or reject it." />;
      return (
        <View style={styles.detail}>
          <Text style={styles.title}>{proposal.pageTitle}</Text>
          <Muted>{proposal.agent} · {formatDate(proposal.createdAt)} · Source: {proposal.source}</Muted>
          <DiffViewer before={proposal.current || "(new page)"} after={proposal.proposed} beforeLabel="Current" afterLabel="Proposed" />
          <Row>
            <Button
              label="Approve"
              variant="primary"
              onPress={async () => {
                await approveProposal(proposal.id);
                setSelected(null);
                refresh();
              }}
            />
            <Button
              label="Edit and approve"
              onPress={async () => {
                await approveProposal(proposal.id);
                refresh();
                setActiveTab("Pages");
              }}
            />
            <Button
              label="Reject"
              variant="danger"
              onPress={async () => {
                await rejectProposal(proposal.id);
                setSelected(null);
                refresh();
              }}
            />
          </Row>
        </View>
      );
    })()
  );

  return (
    <Screen title="Knowledge" subtitle="Curated pages and the approval queue.">
      {pages.error ? <Notice tone="danger" text={pages.error} actionLabel="Retry" onAction={pages.reload} /> : null}
      <SplitView list={listPane} detail={detailPane} detailActive={!!selected} />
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

export default KnowledgeScreen;
