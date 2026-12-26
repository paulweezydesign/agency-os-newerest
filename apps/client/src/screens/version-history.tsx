import { useEffect, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { Pressable, StyleSheet, Text } from "react-native";

import { DiffViewer } from "@/components/diff-viewer";
import { Screen, Section } from "@/components/screen";
import { Button, Chip, Loading, Muted, Notice, Row } from "@/components/ui";
import { useVersions } from "@/hooks/use-versions";
import type { VersionedKind } from "@/lib/data";
import { colors, radius, spacing } from "@/lib/theme";
import { formatDate } from "@/utils/format-date";

const VersionHistoryScreen = () => {
  const { kind, id } = useLocalSearchParams<{ kind: VersionedKind; id: string }>();
  const { item, versions, loading, error, reload, rollbackTo } = useVersions(kind, id);
  const [selected, setSelected] = useState<string | null>(null);
  const [compareWith, setCompareWith] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => {
    if (versions.length && !selected) {
      setSelected(versions[0].id);
      setCompareWith(versions[1]?.id ?? null);
    }
  }, [versions.length]);

  if (loading && !item) return <Screen title="Version history"><Loading rows={5} /></Screen>;
  if (!item) return <Screen title="Version history"><Notice tone="danger" text={error ?? "Record not found"} actionLabel="Retry" onAction={reload} /></Screen>;

  const current = versions.find((v) => v.id === selected) ?? versions[0];
  const previous = versions.find((v) => v.id === compareWith) ?? versions[versions.indexOf(current) + 1];
  const isCurrent = current?.id === versions[0]?.id;

  return (
    <Screen title={item.title} subtitle={`${item.kind} · ${versions.length} dated versions. Every save adds a version; nothing is overwritten.`}>
      {error ? <Notice tone="danger" text={error} actionLabel="Retry" onAction={reload} /> : null}
      <Section title="Versions">
        {versions.map((version, index) => (
          <Pressable
            key={version.id}
            style={[styles.row, version.id === current?.id && styles.selected]}
            onPress={() => {
              setSelected(version.id);
              setCompareWith(versions[index + 1]?.id ?? null);
            }}
          >
            <Row style={{ justifyContent: "space-between" }}>
              <Text style={styles.versionTitle}>Version {version.number}</Text>
              {index === 0 ? <Chip label="Current" tone="success" /> : null}
            </Row>
            <Muted>
              {formatDate(version.effectiveDate)} · {version.author}
            </Muted>
            <Muted>{version.changeNote}</Muted>
            <Muted>Diff: {version.diffSummary}</Muted>
          </Pressable>
        ))}
      </Section>

      <Section title="Compare" subtitle="Pick any two versions to compare.">
        <Row>
          {versions.map((version) => (
            <Button
              key={version.id}
              compact
              label={`Compare with v${version.number}`}
              variant={version.id === previous?.id ? "primary" : "secondary"}
              onPress={() => setCompareWith(version.id)}
            />
          ))}
        </Row>
        {current && previous ? (
          <DiffViewer
            before={previous.content || "(empty)"}
            after={current.content || "(empty)"}
            beforeLabel={`Version ${previous.number}`}
            afterLabel={`Version ${current.number}`}
          />
        ) : (
          <Muted>This item has one version, so there is nothing to compare yet.</Muted>
        )}
      </Section>

      {!isCurrent && current ? (
        <Section title="Rollback">
          <Muted>Rolling back copies version {current.number} forward as the newest version. History stays intact.</Muted>
          {confirm === current.id ? (
            <Notice
              tone="warning"
              text={`Create a new version with the contents of version ${current.number}?`}
              actionLabel="Confirm rollback"
              onAction={async () => {
                await rollbackTo(current.id);
                setConfirm(null);
                setSelected(null);
              }}
            />
          ) : (
            <Button label={`Roll back to version ${current.number}`} variant="danger" onPress={() => setConfirm(current.id)} />
          )}
        </Section>
      ) : null}
    </Screen>
  );
};

const styles = StyleSheet.create({
  row: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  versionTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
});

export default VersionHistoryScreen;
