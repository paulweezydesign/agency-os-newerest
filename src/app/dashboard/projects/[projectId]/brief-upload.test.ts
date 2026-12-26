import { describe, expect, it } from "vitest";
import {
  BRIEF_UPLOAD_EMPTY_ERROR,
  BRIEF_UPLOAD_READ_ERROR,
  BRIEF_UPLOAD_SIZE_ERROR,
  BRIEF_UPLOAD_TYPE_ERROR,
  readBriefUpload,
} from "./brief-upload";

const file = (name: string, text: string, size = text.length) =>
  ({ name, size, text: async () => text }) as unknown as File;

describe("reading a structured intake upload", () => {
  it.each(["brief.txt", "brief.md", "brief.markdown"])("reads %s as editable source text", async name => {
    await expect(readBriefUpload(file(name, "Client request"))).resolves.toBe("Client request");
  });

  it("refuses a non-text file", async () => {
    await expect(readBriefUpload(file("brief.pdf", "not a text brief"))).rejects.toThrow(BRIEF_UPLOAD_TYPE_ERROR);
  });

  it("refuses an oversized or empty file", async () => {
    await expect(readBriefUpload(file("brief.txt", "x", 50_001))).rejects.toThrow(BRIEF_UPLOAD_SIZE_ERROR);
    await expect(readBriefUpload(file("brief.txt", [" ", ""].join(String.fromCharCode(10))))).rejects.toThrow(BRIEF_UPLOAD_EMPTY_ERROR);
  });

  it("uses a fixed message when reading fails", async () => {
    const broken = {
      name: "brief.txt",
      size: 10,
      text: async () => { throw new Error("private file details"); },
    } as unknown as File;
    await expect(readBriefUpload(broken)).rejects.toThrow(BRIEF_UPLOAD_READ_ERROR);
  });
});
