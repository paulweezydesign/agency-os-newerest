import { describe, expect, it } from "vitest";

import { fileTypeOf } from "./file-type";

describe("fileTypeOf", () => {
  it.each([
    ["brief.pdf", "pdf"],
    ["Proposal.DOCX", "docx"],
    ["notes.md", "markdown"],
    ["page.htm", "html"],
    ["readme.txt", "text"],
    ["screenshot.jpeg", "image"],
  ] as const)("maps %s to %s", (name, expected) => {
    expect(fileTypeOf(name)).toBe(expected);
  });

  it("returns unknown for unsupported or missing extensions", () => {
    expect(fileTypeOf("archive.zip")).toBe("unknown");
    expect(fileTypeOf("Makefile")).toBe("unknown");
  });
});
