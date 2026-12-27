import { MAX_BRIEF_SOURCE_LENGTH, MAX_BRIEF_UPLOAD_BYTES } from "@/lib/project-artifacts/schemas";

const TEXT_EXTENSION = /\.(txt|md|markdown)$/i;
export const BRIEF_UPLOAD_TYPE_ERROR = "Choose a .txt, .md, or .markdown file.";
export const BRIEF_UPLOAD_SIZE_ERROR = "Choose a text or Markdown file up to 50,000 bytes.";
export const BRIEF_UPLOAD_EMPTY_ERROR = "The uploaded brief is empty.";
export const BRIEF_UPLOAD_READ_ERROR = "The file could not be read. Try another text or Markdown file.";

export const readBriefUpload = async (file: File): Promise<string> => {
  if (!TEXT_EXTENSION.test(file.name)) throw new Error(BRIEF_UPLOAD_TYPE_ERROR);
  if (file.size > MAX_BRIEF_UPLOAD_BYTES) throw new Error(BRIEF_UPLOAD_SIZE_ERROR);

  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new Error(BRIEF_UPLOAD_READ_ERROR);
  }
  if (!text.trim()) throw new Error(BRIEF_UPLOAD_EMPTY_ERROR);
  if (text.length > MAX_BRIEF_SOURCE_LENGTH) throw new Error(BRIEF_UPLOAD_SIZE_ERROR);
  return text;
};
