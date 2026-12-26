import { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Platform, StyleSheet, Text, View } from "react-native";

import { FileDrop } from "@/components/file-drop";
import { EmptyState, Screen, Section } from "@/components/screen";
import { Button, Chip, Field, Loading, Meta, Muted, Notice, OptionPicker, ProgressBar, Row } from "@/components/ui";
import { usePolling, useScreenData } from "@/hooks/use-screen-data";
import {
  collectionOptions,
  draftKnowledgePage,
  getDocument,
  getDocumentDownload,
  resolveSuggestedTag,
  retryIngestion,
  saveDocument,
  setDocumentStatus,
  uploadDocumentVersion,
} from "@/lib/data";
import { downloadDocument } from "@/lib/download-document";
import { colors, radius, spacing } from "@/lib/theme";
import { fileTypeOf, type PickedFile } from "@/utils/file-type";
import { formatDate } from "@/utils/format-date";

const INGESTION_STEPS = ["Stored", "Text extracted", "Chunked", "Embedded", "Summary generated"];
const TYPE_ICONS: Record<string, string> = { pdf: "▤", docx: "▤", markdown: "↓", html: "‹›", text: "≡", image: "▧" };

const DocumentTypeIcon = ({ type }: { type: string }) => (
  <View style={styles.typeIcon} accessibilityRole="image" accessibilityLabel={`${type} document`}>
    <Text style={styles.typeIconText}>{TYPE_ICONS[type] ?? "▤"}</Text>
  </View>
);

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
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  useEffect(() => {
    if (!doc) return;
    setTitle(doc.title);
    setTags(doc.tags.join(", "));
    setCollection(doc.collection);
    setClient(doc.client);
    setProject(doc.project);
  }, [doc?.id, doc?.updatedAt]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    window.document.title = doc ? `${doc.title} | Library` : "Library document";
    return () => { window.document.title = "RAG Starter"; };
  }, [doc?.title]);

  usePolling(() => { reload(); onChanged?.(); }, 2500, !!doc && doc.ingestionStep < 5 && !doc.ingestionFailed);

  const run = async (key: string, action: () => Promise<void>, success?: string) => {
    if (busy) return false;
    setBusy(key);
    setActionError(null);
    setMessage(null);
    try {
      await action();
      if (success) setMessage(success);
      reload();
      onChanged?.();
      return true;
    } catch (cause: unknown) {
      setActionError(cause instanceof Error ? cause.message : "The action could not be completed. Try again.");
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (loading && !doc) return <Loading rows={5} />;
  if (!doc && error) {
    return (
      <EmptyState
        title="Couldn’t load this document"
        body={error}
        action={<Row><Button label="Retry" onPress={reload} /><Button label="Back to the Library" variant="ghost" onPress={() => router.push("/library")} /></Row>}
      />
    );
  }
  if (!doc) {
    return <EmptyState title="Document not found" body="It may have been removed." action={<Button label="Back to the Library" onPress={() => router.push("/library")} />} />;
  }

  const save = async () => {
    const saved = await run("save", () => saveDocument(doc.id, {
      title: title.trim(),
      tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean),
      collection,
      client: client.trim(),
      project: project.trim(),
    }, note.trim()), "Saved as a new version.");
    if (saved) {
      setNote("");
      setEditing(false);
    }
  };

  const cancelEdit = () => {
    setTitle(doc.title);
    setTags(doc.tags.join(", "));
    setCollection(doc.collection);
    setClient(doc.client);
    setProject(doc.project);
    setNote("");
    setEditing(false);
  };

  const upload = async (file: PickedFile) => {
    await run("upload", async () => {
      await uploadDocumentVersion(doc.id, { name: file.name, type: fileTypeOf(file.name), uri: file.uri, mimeType: file.mimeType });
    }, "New version uploaded. Ingestion started.");
  };

  const download = async () => {
    await run("download", async () => {
      await downloadDocument(await getDocumentDownload(doc.id));
    }, "Download prepared.");
  };

  return (
    <View style={styles.detail}>
      <View style={styles.header}>
        <DocumentTypeIcon type={doc.type} />
        <View style={styles.heading}>
          <Text style={styles.title}>{doc.title}</Text>
          <Muted>v{doc.versions[0]?.number ?? "—"} · updated {formatDate(doc.updatedAt)}</Muted>
        </View>
        <Chip label={doc.status} tone={doc.status === "Active" ? "success" : "neutral"} />
      </View>
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      {actionError ? <Notice tone="danger" text={actionError} /> : null}
      {message ? <Notice tone="success" text={message} /> : null}

      {doc.ingestionStep < INGESTION_STEPS.length ? (
        <Section title="Ingestion" subtitle={doc.ingestionFailed ? "This version needs attention." : `${doc.ingestionStep} of ${INGESTION_STEPS.length} steps complete`}>
          {doc.ingestionFailed ? (
            <Notice tone="danger" text="Ingestion failed for this file." actionLabel={busy === "ingestion" ? "Retrying…" : "Retry"} onAction={() => run("ingestion", () => retryIngestion(doc.id))} />
          ) : (
            <>
              <ProgressBar value={doc.ingestionStep} max={INGESTION_STEPS.length} />
              {INGESTION_STEPS.map((step, index) => (
                <Row key={step}>
                  <Chip label={index < doc.ingestionStep ? "✓" : `${index + 1}`} tone={index < doc.ingestionStep ? "success" : "neutral"} />
                  <Muted>{step}</Muted>
                </Row>
              ))}
            </>
          )}
        </Section>
      ) : null}

      <Section title="Summary and tags">
        <Text style={styles.body}>{doc.summary || "The summary is generated once ingestion finishes."}</Text>
        {doc.tags.length ? <Row>{doc.tags.map((tag) => <Chip key={tag} label={tag} />)}</Row> : null}
        {doc.suggestedTags.length ? (
          <>
            <Muted>Suggested tags</Muted>
            {doc.suggestedTags.map((tag) => (
              <Row key={tag}>
                <Chip label={tag} tone="active" />
                <Button label="Accept" compact disabled={busy !== null} onPress={() => run(`tag-${tag}`, () => resolveSuggestedTag(doc.id, tag, true))} />
                <Button label="Dismiss" compact variant="ghost" disabled={busy !== null} onPress={() => run(`tag-${tag}`, () => resolveSuggestedTag(doc.id, tag, false))} />
              </Row>
            ))}
          </>
        ) : null}
      </Section>

      <Section title="Metadata" action={editing ? undefined : <Button label="Edit" compact onPress={() => setEditing(true)} />}>
        {editing ? (
          <>
            <Field label="Title" value={title} onChangeText={setTitle} error={!title.trim() ? "Title is required." : undefined} />
            <Field label="Tags (comma separated)" value={tags} onChangeText={setTags} />
            <OptionPicker label="Collection" value={collection} options={collectionOptions} onChange={setCollection} />
            <Field label="Client" value={client} onChangeText={setClient} />
            <Field label="Project" value={project} onChangeText={setProject} />
            <Field label="Change note (optional)" value={note} onChangeText={setNote} placeholder="What changed?" />
            <Muted>Saving adds a new version. Nothing is edited in place.</Muted>
            <Row>
              <Button label={busy === "save" ? "Saving…" : "Save new version"} variant="primary" disabled={!title.trim() || busy !== null} onPress={save} />
              <Button label="Cancel" disabled={busy !== null} onPress={cancelEdit} />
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
        <FileDrop multiple={false} disabled={busy !== null} label={busy === "upload" ? "Uploading…" : "Upload new version"} onFiles={([file]) => { if (file) void upload(file); }} />
        <Muted>A file upload creates a new version; only changed chunks are re-embedded.</Muted>
        {doc.versions.slice(0, 3).map((version) => (
          <View key={version.id} style={styles.version}>
            <Text style={styles.versionTitle}>v{version.number} · {version.changeNote}</Text>
            <Muted>{formatDate(version.effectiveDate)} · {version.author}</Muted>
          </View>
        ))}
      </Section>

      <Section title="Actions">
        <Row>
          <Button label={busy === "download" ? "Preparing…" : "Download"} disabled={busy !== null} onPress={download} />
          <Button label="Draft Knowledge page" disabled={busy !== null} onPress={async () => {
            const drafted = await run("draft", () => draftKnowledgePage(doc.id), "Knowledge page sent to the approval queue.");
            if (drafted) router.push("/knowledge?tab=queue");
          }} />
          {doc.status === "Active" ? (
            <Button label="Archive" variant="danger" disabled={busy !== null} onPress={() => setConfirmArchive(true)} />
          ) : (
            <Button label="Restore" disabled={busy !== null} onPress={() => run("restore", () => setDocumentStatus(doc.id, "Active"), "Document restored.")} />
          )}
        </Row>
        {confirmArchive ? (
          <>
            <Notice
              tone="warning"
              text="Archiving hides this document from the active library. Versions stay available and you can restore it."
              actionLabel={busy === "archive" ? "Archiving…" : "Confirm archive"}
              onAction={async () => {
                const archived = await run("archive", () => setDocumentStatus(doc.id, "Archived"), "Document archived.");
                if (archived) setConfirmArchive(false);
              }}
            />
            <Button label="Cancel archive" compact variant="ghost" onPress={() => setConfirmArchive(false)} />
          </>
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
  header: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.md },
  heading: { gap: spacing.xs, flex: 1, minWidth: 180 },
  typeIcon: { width: 44, height: 44, borderRadius: radius.md, backgroundColor: colors.accentSoft, alignItems: "center", justifyContent: "center" },
  typeIconText: { color: colors.accent, fontSize: 24, fontWeight: "700" },
  title: { fontSize: 20, fontWeight: "700", color: colors.text, flexShrink: 1 },
  body: { fontSize: 15, lineHeight: 22, color: colors.text },
  version: { gap: 2 },
  versionTitle: { color: colors.text, fontSize: 14, fontWeight: "600" },
});

export default LibraryDocumentScreen;
