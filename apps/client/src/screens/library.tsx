import { useMemo, useState } from "react";
import { useRouter } from "expo-router";
import { useWindowDimensions } from "react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { FileDrop } from "@/components/file-drop";
import { EmptyState, Screen, Section } from "@/components/screen";
import { SplitView, splitAvailable } from "@/components/split-view";
import { Button, Chip, Field, Loading, Muted, Notice, OptionPicker, Row } from "@/components/ui";
import { DocumentDetail } from "@/screens/library-document";
import { useScreenData } from "@/hooks/use-screen-data";
import { useUpload } from "@/hooks/use-upload";
import { listDocuments } from "@/lib/data";
import { colors, radius, spacing } from "@/lib/theme";
import { versionAsOf } from "@/lib/versions";
import { formatDate } from "@/utils/format-date";

const LibraryScreen = () => {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = splitAvailable(width);
  const { data, loading, error, reload } = useScreenData(listDocuments);
  const { items, enqueue, retry } = useUpload(reload);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("Active");
  const [type, setType] = useState("All");
  const [collection, setCollection] = useState("All");
  const [client, setClient] = useState("All");
  const [asOf, setAsOf] = useState("");
  const [sort, setSort] = useState("Updated");
  const [selected, setSelected] = useState<string | null>(null);

  const documents = data ?? [];
  const types = useMemo(() => ["All", ...new Set(documents.map((d) => d.type))], [documents]);
  const collections = useMemo(() => ["All", ...new Set(documents.map((d) => d.collection))], [documents]);
  const clients = useMemo(() => ["All", ...new Set(documents.map((d) => d.client))], [documents]);

  const filtered = documents
    .filter((d) => d.status === status)
    .filter((d) => (type === "All" ? true : d.type === type))
    .filter((d) => (collection === "All" ? true : d.collection === collection))
    .filter((d) => (client === "All" ? true : d.client === client))
    .filter((d) => (query.trim() ? `${d.title} ${d.summary} ${d.snippet} ${d.tags.join(" ")}`.toLowerCase().includes(query.toLowerCase()) : true))
    .sort((a, b) => (sort === "Title" ? a.title.localeCompare(b.title) : b.updatedAt.localeCompare(a.updatedAt)));

  const clearFilters = () => {
    setQuery("");
    setType("All");
    setCollection("All");
    setClient("All");
    setAsOf("");
  };

  const list = (
    <View style={styles.list}>
      <Field label="Search the library" value={query} onChangeText={setQuery} placeholder="Hybrid search: keywords and meaning" />
      <OptionPicker label="Status" value={status} options={["Active", "Archived"]} onChange={setStatus} />
      <OptionPicker label="Type" value={type} options={types} onChange={setType} />
      <OptionPicker label="Collection" value={collection} options={collections} onChange={setCollection} />
      <OptionPicker label="Client" value={client} options={clients} onChange={setClient} />
      <Field label="As of date (YYYY-MM-DD)" value={asOf} onChangeText={setAsOf} placeholder="See the library as it stood that day" />
      <OptionPicker label="Sort" value={sort} options={["Updated", "Title"]} onChange={setSort} />
      {loading && !data ? <Loading rows={4} /> : null}
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      {filtered.map((doc) => {
        const version = asOf ? versionAsOf(doc.versions, asOf) : doc.versions[0];
        return (
          <Pressable key={doc.id} onPress={() => (wide ? setSelected(doc.id) : router.push(`/library/${doc.id}`))} style={[styles.card, selected === doc.id && styles.selected]}>
            <Row style={{ justifyContent: "space-between" }}>
              <Text style={styles.title}>{doc.title}</Text>
              <Chip label={doc.type} />
            </Row>
            {query && doc.snippet ? <Muted>{doc.snippet}</Muted> : null}
            <Muted>
              {doc.collection} · {doc.client} · v{version?.number ?? "—"} · {formatDate(doc.updatedAt)}
            </Muted>
            {doc.tags.length ? <Muted>Tags: {doc.tags.join(", ")}</Muted> : null}
            {doc.ingestionStep < 5 ? (
              <Chip label={doc.ingestionFailed ? "Ingestion failed" : "Ingesting"} tone={doc.ingestionFailed ? "danger" : "active"} />
            ) : null}
          </Pressable>
        );
      })}
      {data && !documents.filter((d) => d.status === status).length ? (
        <EmptyState title={status === "Active" ? "No documents yet" : "Nothing archived"} body="Drop PDF, DOCX, Markdown, HTML, text or image files above to start your library." />
      ) : null}
      {data && documents.length > 0 && !filtered.length ? (
        <Notice text="No documents match your search." actionLabel="Clear filters" onAction={clearFilters} />
      ) : null}
    </View>
  );

  return (
    <Screen title="Library" subtitle="Upload, search and download documents.">
      <Section title="Upload">
        <FileDrop onFiles={enqueue} />
        {items.map((item) => (
          <Row key={item.id} style={styles.uploadRow}>
            <Text style={styles.uploadName}>{item.file.name}</Text>
            <Chip
              label={item.status}
              tone={item.status === "failed" ? "danger" : item.status === "done" ? "success" : "active"}
            />
            {item.status === "failed" ? <Button label="Retry" compact onPress={() => retry(item.id)} /> : null}
          </Row>
        ))}
      </Section>
      <SplitView
        list={list}
        detail={
          selected ? (
            <DocumentDetail docId={selected} onChanged={reload} />
          ) : (
            <EmptyState title="Select a document" body="On a wide screen the document opens here. On Android, tap a document to open it." />
          )
        }
      />
    </Screen>
  );
};

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  title: { fontSize: 15, fontWeight: "600", color: colors.text, flexShrink: 1 },
  uploadRow: { justifyContent: "space-between" },
  uploadName: { fontSize: 14, color: colors.text, flexShrink: 1 },
});

export default LibraryScreen;
