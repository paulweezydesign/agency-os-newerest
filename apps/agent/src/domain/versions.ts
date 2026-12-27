import type { DocVersion, VersionedItem } from "./types.js";

export const nextVersionNumber = (versions: DocVersion[]): number =>
  versions.reduce((max, v) => Math.max(max, v.number), 0) + 1;

export type VersionFile = { fileName?: string; fileUri?: string; mimeType?: string };

/** A save appends a dated version; nothing is edited in place. */
export const appendVersion = (
  versions: DocVersion[],
  content: string,
  changeNote: string,
  author = "pwdesignhtx",
  effectiveDate = new Date().toISOString().slice(0, 10),
  file?: VersionFile,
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
export const rollbackVersion = (item: VersionedItem, versionId: string): VersionedItem => {
  const target = item.versions.find((v) => v.id === versionId);
  if (!target) throw new Error("Version not found");
  return { ...item, versions: appendVersion(item.versions, target.content, `Rolled back to version ${target.number}`) };
};
