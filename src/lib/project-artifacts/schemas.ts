import { z } from "zod";

export const artifactKindSchema = z.enum(["brief", "sow", "mvp_scaffold"]);

export const MAX_BRIEF_ITEMS_PER_SECTION = 25;
export const MAX_BRIEF_ITEM_LENGTH = 600;
export const MAX_BRIEF_SOURCE_LENGTH = 50_000;
export const MAX_BRIEF_UPLOAD_BYTES = 50_000;

export const STRUCTURED_BRIEF_SECTIONS = [
  { key: "objectives", label: "Objectives" },
  { key: "deliverables", label: "Deliverables" },
  { key: "constraints", label: "Constraints" },
  { key: "assumptions", label: "Assumptions" },
  { key: "risks", label: "Risks" },
  { key: "unansweredQuestions", label: "Unanswered questions" },
] as const;

const briefItemsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "Remove empty brief items.")
      .max(MAX_BRIEF_ITEM_LENGTH, "Keep each brief item to 600 characters or fewer."),
  )
  .max(MAX_BRIEF_ITEMS_PER_SECTION, "Keep each brief section to 25 items or fewer.");

export const structuredBriefSchema = z.strictObject({
  objectives: briefItemsSchema,
  deliverables: briefItemsSchema,
  constraints: briefItemsSchema,
  assumptions: briefItemsSchema,
  risks: briefItemsSchema,
  unansweredQuestions: briefItemsSchema,
});

export const projectArtifactSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  kind: artifactKindSchema,
  title: z.string().min(1),
  body: z.string().min(1),
  structuredBrief: structuredBriefSchema.nullable().optional(),
  createdAt: z.string().min(1),
});

export const createArtifactInputSchema = z.object({
  title: z.string().trim().min(1, "Enter a title."),
  body: z.string().trim().min(1, "Write the body; it can't be only spaces."),
  structuredBrief: structuredBriefSchema.optional(),
});

export const briefIntakeInputSchema = z.object({
  source: z
    .string()
    .trim()
    .min(1, "Paste a client request, notes, or upload a brief.")
    .max(MAX_BRIEF_SOURCE_LENGTH, "Keep the intake source to 50,000 characters or fewer."),
});

export const updateStructuredBriefInputSchema = z.object({
  artifactId: z.string().min(1, "artifactId is required"),
  title: z.string().trim().min(1, "Enter a title."),
  structuredBrief: structuredBriefSchema,
});

export const sendSowInputSchema = z.object({
  artifactId: z.string().min(1, "artifactId is required"),
});

export const briefLines = (value: unknown): string[] =>
  String(value ?? "")
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

export const renderStructuredBrief = (brief: StructuredBrief): string =>
  STRUCTURED_BRIEF_SECTIONS.map(({ key, label }) => {
    const items = brief[key];
    return label + "\n" + (items.length > 0 ? items.map((item) => "- " + item).join("\n") : "- None recorded.");
  }).join("\n\n");

export type ArtifactKind = z.infer<typeof artifactKindSchema>;
export type StructuredBrief = z.infer<typeof structuredBriefSchema>;
export type ProjectArtifact = z.infer<typeof projectArtifactSchema>;
export type CreateArtifactInput = z.infer<typeof createArtifactInputSchema>;
export type BriefIntakeInput = z.infer<typeof briefIntakeInputSchema>;
export type UpdateStructuredBriefInput = z.infer<typeof updateStructuredBriefInputSchema>;
export type SendSowInput = z.infer<typeof sendSowInputSchema>;
