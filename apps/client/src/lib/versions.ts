import type { DocVersion, VersionedItem } from "@/types";

export const currentVersion = (versions: DocVersion[]): DocVersion => versions[0];

export const nextVersionNumber = (versions: DocVersion[]): number =>
  versions.reduce((max, v) => Math.max(max, v.number), 0) + 1;

/** A save appends a dated version; nothing is edited in place. */
export const appendVersion = (
  versions: DocVersion[],
  content: string,
  changeNote: string,
  author = "pwdesignhtx",
  effectiveDate = new Date().toISOString().slice(0, 10),
  file: Pick<DocVersion, "fileName" | "fileUri" | "mimeType"> = {},
): DocVersion[] => [
  {
    id: `v-${nextVersionNumber(versions)}-${effectiveDate}`,
    number: nextVersionNumber(versions),
    effectiveDate,
    author,
    changeNote: changeNote || "Updated",
    diffSummary: changeNote || "Updated",
    content,
    ...file,
  },
  ...versions,
];

/** A rollback copies an old version forward as the newest, keeping history intact. */
export const rollbackVersion = (
  item: VersionedItem,
  versionId: string,
  effectiveDate?: string,
): VersionedItem => {
  const target = item.versions.find((v) => v.id === versionId);
  if (!target) throw new Error("Version not found");
  return {
    ...item,
    versions: appendVersion(
      item.versions,
      target.content,
      `Rolled back to version ${target.number}`,
      "pwdesignhtx",
      effectiveDate,
    ),
  };
};

/** The "as of" view: the newest version effective on or before the given day. */
export const versionAsOf = (versions: DocVersion[], day: string): DocVersion | null =>
  versions.find((v) => v.effectiveDate <= day) ?? null;
