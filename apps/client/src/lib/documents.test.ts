import { describe, expect, it } from "vitest";

import {
  getDocument,
  getDocumentDownload,
  listDocuments,
  saveDocument,
  uploadDocuments,
  uploadDocumentVersion,
} from "@/lib/data";

const createDocument = async (name: string) => {
  await uploadDocuments([{ name, type: "markdown", uri: `file:///${name}`, mimeType: "text/markdown" }]);
  const documents = await listDocuments();
  const document = documents.find((item) => item.versions[0]?.fileName === name);
  if (!document) throw new Error("Uploaded document missing");
  return document;
};

describe("Library documents", () => {
  it("advances ingestion when only the document detail is read", async () => {
    const uploaded = await createDocument("standalone-ingestion.md");
    const firstRead = await getDocument(uploaded.id);

    expect(firstRead?.ingestionStep).toBe(uploaded.ingestionStep + 1);

    let current = firstRead;
    while (current && current.ingestionStep < 5) current = await getDocument(uploaded.id);

    expect(current?.ingestionStep).toBe(5);
    expect(current?.summary).toContain(uploaded.title);
  });

  it("uploads a new version without replacing earlier history", async () => {
    const uploaded = await createDocument("version-upload.md");
    const originalVersion = uploaded.versions[0];

    const updated = await uploadDocumentVersion(uploaded.id, {
      name: "version-upload-v2.md",
      type: "markdown",
      uri: "file:///version-upload-v2.md",
      mimeType: "text/markdown",
    });

    expect(updated.versions[0]?.number).toBe(originalVersion.number + 1);
    expect(updated.versions[0]?.fileName).toBe("version-upload-v2.md");
    expect(updated.versions[0]?.changeNote).toBe("Uploaded new version");
    expect(updated.versions.slice(1)).toEqual(uploaded.versions);
    expect(updated.ingestionStep).toBe(1);
  });

  it("keeps the uploaded file on a metadata-save version and download", async () => {
    const uploaded = await createDocument("metadata-save.md");
    const original = uploaded.versions[0];

    await saveDocument(uploaded.id, {
      title: "Renamed document",
      tags: ["approved"],
      collection: uploaded.collection,
      client: uploaded.client,
      project: uploaded.project,
    }, "Updated metadata");

    const updated = await getDocument(uploaded.id);
    expect(updated?.title).toBe("Renamed document");
    expect(updated?.versions[0]?.fileUri).toBe(original.fileUri);
    expect(updated?.versions.map((version) => version.id)).toContain(original.id);

    const download = await getDocumentDownload(uploaded.id);
    expect(download).toMatchObject({ fileName: "metadata-save.md", fileUri: original.fileUri, mimeType: "text/markdown" });
  });

  it("rejects unsupported new-version files", async () => {
    const uploaded = await createDocument("supported.md");

    await expect(uploadDocumentVersion(uploaded.id, { name: "unsupported.exe", type: "unknown" })).rejects.toThrow("Choose a PDF");
  });
});
