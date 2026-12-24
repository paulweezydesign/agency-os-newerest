import { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Platform, Share, StyleSheet, Text, View } from "react-native";

import { EmptyState, Screen, Section } from "@/components/screen";
import { Button, Chip, Field, Loading, Meta, Muted, Notice, OptionPicker, ProgressBar, Row } from "@/components/ui";
import { usePolling, useScreenData } from "@/hooks/use-screen-data";
import {
  collectionOptions,
  draftKnowledgePage,
  getDocument,
  resolveSuggestedTag,
  retryIngestion,
  saveDocument,
  setDocumentStatus,
} from "@/lib/data";
import { colors, spacing } from "@/lib/theme";
import { formatDate } from "@/utils/format-date";

const INGESTION_STEPS = ["Stored", "Text extracted", "Chunked", "Embedded", "Summary generated"];

export const DocumentDetail = ({ docId, onChanged }: { docId: string; onChanged?: () => void }) => {
  const router = useRouter();
  const { data: doc, loading, error, reload } = useScreenData(() => getDocument(docId), [docId]);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [collection, setCollection] = useState("");
  const [client, setClient] = useState("");
  const [project, setProject] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  useEffect(() => {
    if (!doc) return;
    setTitle(doc.title);
    setTags(doc.tags.join(", "));
    setCollection(doc.collection);
    setClient(doc.client);
    setProject(doc.project);
  }, [doc?.id, doc?.updatedAt]);

  usePolling(() => { reload(); onChanged?.(); }, 2500, !!doc && doc.ingestionStep < 5 && !doc.ingestionFailed);

  if (loading && !doc) return <Loading rows={5} />;
  if (!doc) return <EmptyState title="Document not found" body={error ?? "It may have been removed."} action={<Button label="Back to the library" onPress={() => router.push("/library")} />} />;

  const save = async () => {
    await saveDocument(doc.id, {
      title,
      tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
      collection,
      client,
      project,
    }, note);
    setNote("");
    setEditing(false);
    setMessage("Saved as a new version.");
    reload();
    onChanged?.();
  };

  const download = async () => {
    const text = doc.versions[0]?.content || doc.summary || doc.title;
    if (Platform.OS === "web") {
      const blob = new Blob([text], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = `${doc.title}.txt`;
      anchor.click();
      URL.revokeObjectURL(url);
    } else {
      await Share.share({ message: text, title: doc.title });
    }
    setMessage("Download prepared through a short-lived signed link.");
  };

  return (
    <View style={styles.detail}>
      <Row style={{ justifyContent: "space-between" }}>
        <Text style={styles.title}>{doc.title}</Text>
        <Chip label={doc.status} tone={doc.status === "Active" ? "success" : "neutral"} />
      </Row>
      <Muted>
        {doc.type} · v{doc.versions[0]?.number} · updated {formatDate(doc.updatedAt)}
      </Muted>
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      {message ? <Notice tone="success" text={message} /> : null}

      {doc.ingestionStep < 5 ? (
        <Section title="Ingestion">
          {doc.ingestionFailed ? (
            <Notice tone="danger" text="Ingestion failed for this file." actionLabel="Retry" onAction={async () => { await retryIngestion(doc.id); reload(); }} />
          ) : (
            <>
              <ProgressBar value={doc.ingestionStep} max={INGESTION_STEPS.length} />
              <Muted>{INGESTION_STEPS.slice(0, doc.ingestionStep).join(" → ")}</Muted>
            </>
          )}
        </Section>
      ) : null}

      <Section title="Summary and tags">
        <Text style={styles.body}>{doc.summary || "The summary is generated once ingestion finishes."}</Text>
        <Row>{doc.tags.map((tag) => <Chip key={tag} label={tag} />)}</Row>
        {doc.suggestedTags.length ? (
          <>
            <Muted>Suggested tags</Muted>
            <Row>
              {doc.suggestedTags.map((tag) => (
                <Row key={tag}>
                  <Chip label={tag} tone="active" />
                  <Button label="Accept" compact onPress={async () => { await resolveSuggestedTag(doc.id, tag, true); reload(); }} />
                  <Button label="Dismiss" compact variant="ghost" onPress={async () => { await resolveSuggestedTag(doc.id, tag, false); reload(); }} />
                </Row>
              ))}
            </Row>
          </>
        ) : null}
      </Section>

      <Section
        title="Metadata"
        action={editing ? undefined : <Button label="Edit" compact onPress={() => setEditing(true)} />}
      >
        {editing ? (
          <>
            <Field label="Title" value={title} onChangeText={setTitle} />
            <Field label="Tags (comma separated)" value={tags} onChangeText={setTags} />
            <OptionPicker label="Collection" value={collection} options={collectionOptions} onChange={setCollection} />
            <Field label="Client" value={client} onChangeText={setClient} />
            <Field label="Project" value={project} onChangeText={setProject} />
            <Field label="Change note" value={note} onChangeText={setNote} placeholder="What changed?" />
            <Muted>Saving adds a new version. Nothing is edited in place.</Muted>
            <Row>
              <Button label="Save new version" variant="primary" onPress={save} />
              <Button label="Cancel" onPress={() => setEditing(false)} />
            </Row>
          </>
        ) : (
          <>
            <Meta label="Collection" value={doc.collection} />
            <Meta label="Client" value={doc.client} />
            <Meta label="Project" value={doc.project || "—"} />
          </>
        )}
      </Section>

      <Section title="Versions" action={<Button label="View history" compact onPress={() => router.push(`/history/document/${doc.id}`)} />}>
        {doc.versions.slice(0, 3).map((version) => (
          <Muted key={version.id}>
            v{version.number} · {formatDate(version.effectiveDate)} · {version.author} · {version.changeNote}
          </Muted>
        ))}
      </Section>

      <Section title="Actions">
        <Row>
          <Button label="Download" onPress={download} />
          <Button
            label="Draft Knowledge page"
            onPress={async () => {
              await draftKnowledgePage(doc.id);
              router.push("/knowledge?tab=queue");
            }}
          />
          {doc.status === "Active" ? (
            <Button label="Archive" variant="danger" onPress={() => setConfirmArchive(true)} />
          ) : (
            <Button label="Restore" onPress={async () => { await setDocumentStatus(doc.id, "Active"); reload(); onChanged?.(); }} />
          )}
        </Row>
        {confirmArchive ? (
          <Notice
            tone="warning"
            text="Archiving hides this document from the active library. Versions stay available and you can restore it."
            actionLabel="Confirm archive"
            onAction={async () => {
              await setDocumentStatus(doc.id, "Archived");
              setConfirmArchive(false);
              reload();
              onChanged?.();
            }}
          />
        ) : null}
      </Section>
    </View>
  );
};

const LibraryDocumentScreen = () => {
  const { docId = "" } = useLocalSearchParams<{ docId: string }>();
  return (
    <Screen title="Document" subtitle="Metadata, versions and download.">
      <DocumentDetail docId={docId} />
    </Screen>
  );
};

const styles = StyleSheet.create({
  detail: { gap: spacing.lg },
  title: { fontSize: 20, fontWeight: "700", color: colors.text, flexShrink: 1 },
  body: { fontSize: 15, lineHeight: 22, color: colors.text },
});

export default LibraryDocumentScreen;
