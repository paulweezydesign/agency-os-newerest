import type {
  ChatMessage,
  Dataset,
  Experiment,
  KnowledgePage,
  LibraryDocument,
  Prompt,
  Proposal,
  ResearchRun,
  Settings,
  Skill,
  Thread,
  DocVersion,
  WorkflowConfig,
} from "@/types";

const version = (
  number: number,
  effectiveDate: string,
  content: string,
  changeNote: string,
  author = "pwdesignhtx",
): DocVersion => ({
  id: `v-${number}-${effectiveDate}`,
  number,
  effectiveDate,
  author,
  changeNote,
  diffSummary: number === 1 ? "First version" : changeNote,
  content,
});

const history = (text: string, changeNote: string): DocVersion[] => [
  version(2, "2026-12-22", text, changeNote),
  version(1, "2026-12-18", `${text}\n\nEarlier draft, before the latest review.`, "First version", "Knowledge Curator"),
];

const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({ id, role, text, citations: [], scores: [], feedback: null, ...extra });

export const threads: Thread[] = [
  {
    id: "onboarding",
    title: "How do we onboard a new client?",
    updatedAt: "2026-12-23",
    messages: [
      message("m1", "user", "How do we onboard a new client?"),
      message("m2", "assistant", "Onboarding starts with a kickoff brief and a signed statement of work. The brief captures goals, audience and constraints; the SOW pins scope, deliverables and the deposit. Design review happens before development starts.", {
        citations: [
          { index: 1, title: "Client onboarding runbook", docId: "runbook", page: 2, chunk: "Kickoff brief first, then the SOW. No design work starts before the deposit is recorded." },
          { index: 2, title: "Design review checklist", docId: "checklist", page: 1, chunk: "Every project passes design review before development. Reviewers check layout, states and accessibility." },
        ],
        scores: [
          { label: "Faithfulness", value: 0.96 },
          { label: "Context relevance", value: 0.91 },
          { label: "Answer relevancy", value: 0.93 },
        ],
      }),
    ],
  },
  {
    id: "reports",
    title: "Report writing preferences",
    updatedAt: "2026-12-20",
    messages: [
      message("m3", "user", "Remind me how I like research reports structured."),
      message("m4", "assistant", "You like a short summary first, then findings by section with sources, and open questions at the end.", {
        scores: [{ label: "Answer relevancy", value: 0.88 }],
      }),
    ],
  },
];

export const runs: ResearchRun[] = [
  {
    id: "run-1",
    prompt: "Compare headless CMS options for client marketing sites",
    startedAt: "2026-12-23",
    status: "waiting",
    step: 0,
    attempt: 1,
    enhancedBrief: "",
    questions: [
      "How many client sites need to migrate in the next year?",
      "Do clients edit content themselves, or does the agency?",
      "Is there a budget ceiling per site per month?",
      "Do you need preview deployments for drafts?",
      "Any requirement to self-host?",
      "Which frameworks do the sites use today?",
      "How important is a visual editor for clients?",
      "Do any clients need granular roles and permissions?",
    ],
    answers: {},
    sections: [],
    attempts: [],
    report: "",
    savedVersion: null,
    tokensUsed: 18400,
    dollarsUsed: 0.42,
    tokenCeiling: 400000,
    dollarCeiling: 12,
    pins: [
      { label: "Prompt Enhancer prompt", value: "v2" },
      { label: "Master Research prompt", value: "v4" },
      { label: "Rubric", value: "v2" },
      { label: "Workflow config", value: "v3" },
      { label: "Agent server commit", value: "a1c9f42" },
    ],
  },
  {
    id: "run-2",
    prompt: "Research onboarding patterns for design agencies",
    startedAt: "2026-12-22",
    status: "running",
    step: 3,
    attempt: 2,
    enhancedBrief: "Research onboarding patterns for design agencies, focused on kickoff, asset collection and the first design review. The reader is a solo agency owner.",
    questions: ["Who is the audience?", "What depth do you need?"],
    answers: { "Who is the audience?": "A solo agency owner", "What depth do you need?": "Practical, with examples" },
    sections: [
      { id: "s1", goal: "Kickoff structure", expectedOutput: "Agenda and outputs", status: "Done", findings: "Kickoffs that end with a written brief reduce later scope disputes.", sources: ["Client onboarding runbook, p.2", "Kickoff notes"] },
      { id: "s2", goal: "Asset collection", expectedOutput: "Checklist", status: "Researching", findings: "", sources: [] },
      { id: "s3", goal: "First design review", expectedOutput: "Timing and criteria", status: "Queued", findings: "", sources: [] },
      { id: "s4", goal: "Common failure modes", expectedOutput: "Risks", status: "Redo", findings: "Weak on evidence; needs two more sources.", sources: ["Lessons learned"] },
    ],
    attempts: [
      { number: 1, score: 0.81, reasons: ["Evidence: 0.72. Two sections cite a single source.", "Completeness: 0.84. Failure modes were not covered."], redoneSections: ["Common failure modes"] },
    ],
    report: "",
    savedVersion: null,
    tokensUsed: 152300,
    dollarsUsed: 4.18,
    tokenCeiling: 400000,
    dollarCeiling: 12,
    pins: [
      { label: "Report Writer prompt", value: "v3" },
      { label: "Rubric", value: "v2" },
      { label: "Workflow config", value: "v3" },
      { label: "Agent server commit", value: "a1c9f42" },
    ],
  },
  {
    id: "run-3",
    prompt: "What should our design system documentation include?",
    startedAt: "2026-12-19",
    status: "passed",
    step: 5,
    attempt: 2,
    enhancedBrief: "Cover tokens, components, content guidelines and contribution rules for a small agency design system.",
    questions: ["Who maintains it?"],
    answers: { "Who maintains it?": "The design lead" },
    sections: [
      { id: "s1", goal: "Tokens", expectedOutput: "Token guidance", status: "Done", findings: "Document naming and theming before components.", sources: ["Design conventions"] },
      { id: "s2", goal: "Components", expectedOutput: "Component template", status: "Done", findings: "Each component needs states and accessibility notes.", sources: ["Design review checklist"] },
      { id: "s3", goal: "Contribution", expectedOutput: "Process", status: "Done", findings: "Changes go through review and a dated version.", sources: ["Design conventions"] },
    ],
    attempts: [
      { number: 1, score: 0.86, reasons: ["Completeness: 0.82. Contribution rules were missing."], redoneSections: ["Contribution"] },
      { number: 2, score: 0.94, reasons: [], redoneSections: [] },
    ],
    report: "Design system documentation should start with tokens and naming, then a template per component covering states and accessibility, and finish with a contribution process that versions every change.",
    savedVersion: 2,
    tokensUsed: 121000,
    dollarsUsed: 3.36,
    tokenCeiling: 400000,
    dollarCeiling: 12,
    pins: [{ label: "Rubric", value: "v2" }, { label: "Workflow config", value: "v3" }, { label: "Agent server commit", value: "9d41b02" }],
  },
  {
    id: "run-4",
    prompt: "Evaluate OCR providers for scanned client briefs",
    startedAt: "2026-12-17",
    status: "stopped",
    step: 5,
    attempt: 4,
    enhancedBrief: "Compare OCR providers for scanned briefs, with attention to handwriting and cost.",
    questions: ["Volume per month?"],
    answers: { "Volume per month?": "About 300 pages" },
    sections: [
      { id: "s1", goal: "Accuracy", expectedOutput: "Benchmarks", status: "Done", findings: "Accuracy varies most on handwriting.", sources: ["OCR comparison notes"] },
      { id: "s2", goal: "Cost", expectedOutput: "Pricing", status: "Done", findings: "Pricing is per page with volume tiers.", sources: ["OCR comparison notes"] },
    ],
    attempts: [
      { number: 1, score: 0.71, reasons: ["Evidence: 0.66. No primary benchmarks."], redoneSections: ["Accuracy"] },
      { number: 4, score: 0.85, reasons: ["Evidence: 0.8. Benchmarks are still second-hand."], redoneSections: [] },
    ],
    report: "Best draft: OCR choice depends mostly on handwriting volume. Benchmarks are second-hand and need a small in-house test before committing.",
    savedVersion: null,
    tokensUsed: 389000,
    dollarsUsed: 11.4,
    tokenCeiling: 400000,
    dollarCeiling: 12,
    pins: [{ label: "Rubric", value: "v2" }, { label: "Workflow config", value: "v2" }, { label: "Agent server commit", value: "77be110" }],
  },
];

export const documents: LibraryDocument[] = [
  {
    id: "runbook",
    title: "Client onboarding runbook",
    type: "pdf",
    tags: ["process", "onboarding"],
    suggestedTags: ["kickoff"],
    collection: "Runbooks",
    client: "Internal",
    project: "AgencyOS v2",
    summary: "The agency's onboarding sequence: kickoff brief, SOW, deposit, design review and handoff.",
    status: "Active",
    updatedAt: "2026-12-22",
    ingestionStep: 5,
    ingestionFailed: false,
    versions: history("Onboarding starts with a kickoff brief and a signed statement of work. No design work starts before the deposit is recorded.", "Added the design review gate"),
    snippet: "…kickoff brief first, then the SOW. No design work starts before the deposit is recorded…",
  },
  {
    id: "checklist",
    title: "Design review checklist",
    type: "docx",
    tags: ["design", "quality"],
    suggestedTags: [],
    collection: "Standards",
    client: "Internal",
    project: "AgencyOS v2",
    summary: "What reviewers check before development: layout, states, accessibility and content.",
    status: "Active",
    updatedAt: "2026-12-21",
    ingestionStep: 5,
    ingestionFailed: false,
    versions: history("Every project passes design review before development. Reviewers check layout, states and accessibility.", "Added accessibility checks"),
    snippet: "…reviewers check layout, empty and error states, and accessibility…",
  },
  {
    id: "conventions",
    title: "Design conventions",
    type: "markdown",
    tags: ["design", "conventions"],
    suggestedTags: ["tokens"],
    collection: "Standards",
    client: "Internal",
    project: "AgencyOS v2",
    summary: "Naming, spacing and component conventions for agency design work.",
    status: "Active",
    updatedAt: "2026-12-20",
    ingestionStep: 5,
    ingestionFailed: false,
    versions: history("Document tokens and naming before components. Component changes go through review and a dated version.", "Clarified token naming"),
    snippet: "…document tokens and naming before components…",
  },
  {
    id: "brief-scan",
    title: "Scanned client brief — Northline",
    type: "image",
    tags: ["brief"],
    suggestedTags: ["ocr", "northline"],
    collection: "Briefs",
    client: "Northline",
    project: "Northline rebrand",
    summary: "",
    status: "Active",
    updatedAt: "2026-12-23",
    ingestionStep: 2,
    ingestionFailed: false,
    versions: [version(1, "2026-12-23", "", "First version")],
    snippet: "",
  },
  {
    id: "old-proposal",
    title: "Proposal template (2024)",
    type: "pdf",
    tags: ["proposal"],
    suggestedTags: [],
    collection: "Templates",
    client: "Internal",
    project: "",
    summary: "Superseded proposal template kept for reference.",
    status: "Archived",
    updatedAt: "2026-11-30",
    ingestionStep: 5,
    ingestionFailed: false,
    versions: [version(1, "2026-11-30", "Archived proposal template.", "First version")],
    snippet: "",
  },
];

export const pages: KnowledgePage[] = [
  { id: "kp-1", title: "How we run a kickoff", category: "Process", status: "Active", updatedAt: "2026-12-22", versions: history("Kickoff ends with a written brief: goals, audience, constraints and open questions.", "Added open questions") },
  { id: "kp-2", title: "Design review standards", category: "Design", status: "Active", updatedAt: "2026-12-21", versions: history("Review covers layout, states and accessibility before development.", "Added states") },
  { id: "kp-3", title: "Lessons from the Northline project", category: "Lessons learned", status: "Active", updatedAt: "2026-12-18", versions: history("Asset collection was the bottleneck; ask for files at kickoff.", "First version") },
];

export const proposals: Proposal[] = [
  {
    id: "prop-1",
    pageId: "kp-1",
    pageTitle: "How we run a kickoff",
    agent: "Knowledge Curator",
    source: "Research: onboarding patterns for design agencies",
    createdAt: "2026-12-23",
    current: "Kickoff ends with a written brief: goals, audience, constraints and open questions.",
    proposed: "Kickoff ends with a written brief: goals, audience, constraints and open questions.\n\nAsk for brand assets and logins at kickoff, not after; asset collection was the bottleneck on Northline.",
  },
  {
    id: "prop-2",
    pageId: "new",
    pageTitle: "New page: Report writing conventions",
    agent: "Knowledge Curator",
    source: "Chat: Report writing preferences",
    createdAt: "2026-12-20",
    current: "",
    proposed: "Reports open with a short summary, then findings by section with sources, and open questions at the end.",
  },
];

export const prompts: Prompt[] = [
  { id: "pr-1", agent: "Chat agent", step: "Answer", name: "Answer with citations", versions: history("Answer only from the retrieved chunks. Cite every claim with its chunk number.", "Required a citation per claim") },
  { id: "pr-2", agent: "Prompt Enhancer", step: "Enhance", name: "Clarifying questions", versions: history("Write 8 to 10 non-overlapping questions that you can answer from the user's reply.", "Raised the question count") },
  { id: "pr-3", agent: "Master Research agent", step: "Split", name: "Split the brief", versions: history("Split the brief into 3 to 5 sections, each with a goal and an expected output.", "Added expected output") },
  { id: "pr-4", agent: "Report Writer", step: "Write", name: "Write the report", versions: history("Combine section findings into one report. Keep sources next to each finding.", "Kept sources inline") },
  { id: "pr-5", agent: "Rubric Grader", step: "Grade", name: "Grade against the rubric", versions: history("Score 0 to 1 against the rubric, with one reason per criterion.", "Added reasons") },
];

export const skills: Skill[] = [
  { id: "sk-1", name: "brand-voice", description: "The agency's tone and writing rules.", loadMode: "Startup", agents: ["Chat agent", "Report Writer"], status: "Active", versions: history("# Brand voice\n\nPlain, direct, no filler.", "Shortened the guidance") },
  { id: "sk-2", name: "source-checking", description: "How to verify and cite sources.", loadMode: "On demand", agents: ["Section Researcher", "Rubric Grader"], status: "Active", versions: history("# Source checking\n\nPrefer primary sources; flag second-hand evidence.", "Added second-hand flag") },
  { id: "sk-3", name: "old-outreach", description: "Deprecated outreach templates.", loadMode: "On demand", agents: [], status: "Archived", versions: [version(1, "2026-10-02", "# Outreach\n\nDeprecated.", "First version")] },
];

export const workflows: WorkflowConfig[] = [
  {
    id: "wf-1",
    name: "Research workflow",
    stepPrompts: [
      { step: "Enhance", prompt: "Clarifying questions", version: 2 },
      { step: "Split", prompt: "Split the brief", version: 2 },
      { step: "Write", prompt: "Write the report", version: 2 },
      { step: "Grade", prompt: "Grade against the rubric", version: 2 },
    ],
    criteria: [
      { id: "c1", name: "Evidence", description: "Claims are supported by sources", weight: 0.4 },
      { id: "c2", name: "Completeness", description: "Every section's expected output is covered", weight: 0.35 },
      { id: "c3", name: "Clarity", description: "Readable and well structured", weight: 0.25 },
    ],
    passMark: 0.9,
    attemptLimit: 4,
    minSections: 3,
    maxSections: 5,
    models: [
      { agent: "Master Research agent", model: "gpt-5.2" },
      { agent: "Section Researcher", model: "gpt-5.2-mini" },
      { agent: "Rubric Grader", model: "gpt-5.2-mini" },
    ],
    tokenCeiling: 400000,
    dollarCeiling: 12,
    versions: history("Research workflow config: rubric v2, pass mark 0.90, 4 attempts, 3 to 5 sections.", "Raised the pass mark to 0.90"),
  },
];

// Structured records keep restorable snapshots in their version contents.
workflows.forEach((workflow) => {
  workflow.versions = workflow.versions.map((entry) => ({
    ...entry,
    content: JSON.stringify({ ...workflow, passMark: entry.number === 1 ? 0.85 : workflow.passMark, versions: undefined }, null, 2),
  }));
});

export const datasets: Dataset[] = [
  {
    id: "ds-1",
    name: "Onboarding questions",
    kind: "RAG",
    columns: ["Question", "Expected answer", "Source documents"],
    items: [
      ["How do we onboard a new client?", "Brief, SOW, deposit, then design review", "Client onboarding runbook"],
      ["When does design work start?", "After the deposit is recorded", "Client onboarding runbook"],
      ["What do reviewers check?", "Layout, states and accessibility", "Design review checklist"],
    ],
    versions: history("RAG set for onboarding and review questions.", "Added the review question"),
  },
  {
    id: "ds-2",
    name: "Research prompts",
    kind: "Research",
    columns: ["Prompt", "Prepared answers", "Reference report"],
    items: [["Research onboarding patterns", "Audience: solo agency owner", "Onboarding patterns report"]],
    versions: history("Research set with prepared answers.", "First version"),
  },
  {
    id: "ds-3",
    name: "Hand-scored reports",
    kind: "Grader",
    columns: ["Report", "Hand score"],
    items: [["OCR providers comparison", "0.85"], ["Design system documentation", "0.94"]],
    versions: history("Reports scored by hand to calibrate the grader.", "First version"),
  },
  {
    id: "ds-4",
    name: "Chat feedback",
    kind: "Chat feedback",
    columns: ["Question", "Answer", "Thumbed down"],
    items: [["What is our refund policy?", "No source found for this answer", "2026-12-21"]],
    versions: history("Answers thumbed down in chat.", "First version"),
  },
];

datasets.forEach((dataset) => {
  dataset.versions = dataset.versions.map((entry) => ({
    ...entry,
    content: JSON.stringify(dataset.id === "ds-1" && entry.number === 1 ? dataset.items.slice(0, 2) : dataset.items),
  }));
});

export const experiments: Experiment[] = [
  {
    id: "exp-1",
    datasetId: "ds-1",
    datasetName: "Onboarding questions",
    datasetVersion: 2,
    target: "Chat agent",
    model: "gpt-5.2",
    startedAt: "2026-12-23",
    status: "Complete",
    done: 3,
    total: 3,
    pins: [{ label: "Answer prompt", value: "v2" }, { label: "brand-voice skill", value: "v2" }, { label: "Agent server commit", value: "a1c9f42" }],
    scores: [
      { label: "Faithfulness", value: 0.95 },
      { label: "Context relevance", value: 0.92 },
      { label: "Answer relevancy", value: 0.93 },
      { label: "Citation check", value: 1 },
    ],
    baselineScore: 0.9,
    items: [
      { input: "How do we onboard a new client?", output: "Brief, SOW, deposit, then design review.", scores: [{ label: "Faithfulness", value: 0.97 }, { label: "Citation check", value: 1 }], reasons: ["Every claim maps to a cited chunk."] },
      { input: "When does design work start?", output: "After the deposit is recorded.", scores: [{ label: "Faithfulness", value: 0.96 }, { label: "Citation check", value: 1 }], reasons: ["Matches the runbook."] },
      { input: "What do reviewers check?", output: "Layout and accessibility.", scores: [{ label: "Faithfulness", value: 0.91 }, { label: "Citation check", value: 0.82 }], reasons: ["Omitted empty and error states."] },
    ],
  },
  {
    id: "exp-2",
    datasetId: "ds-1",
    datasetName: "Onboarding questions",
    datasetVersion: 1,
    target: "Chat agent",
    model: "gpt-5.2-mini",
    startedAt: "2026-12-21",
    status: "Complete",
    done: 3,
    total: 3,
    pins: [{ label: "Answer prompt", value: "v1" }, { label: "Agent server commit", value: "9d41b02" }],
    scores: [
      { label: "Faithfulness", value: 0.88 },
      { label: "Context relevance", value: 0.9 },
      { label: "Answer relevancy", value: 0.89 },
      { label: "Citation check", value: 0.79 },
    ],
    baselineScore: 0.9,
    items: [
      { input: "How do we onboard a new client?", output: "Start with a brief.", scores: [{ label: "Faithfulness", value: 0.9 }, { label: "Citation check", value: 0.8 }], reasons: ["Incomplete answer."] },
      { input: "When does design work start?", output: "After kickoff.", scores: [{ label: "Faithfulness", value: 0.84 }, { label: "Citation check", value: 0.75 }], reasons: ["Conflicts with the deposit rule."] },
      { input: "What do reviewers check?", output: "Layout and accessibility.", scores: [{ label: "Faithfulness", value: 0.9 }, { label: "Citation check", value: 0.82 }], reasons: ["Omitted states."] },
    ],
  },
  {
    id: "exp-3",
    datasetId: "ds-2",
    datasetName: "Research prompts",
    datasetVersion: 1,
    target: "Research workflow",
    model: "gpt-5.2",
    startedAt: "2026-12-24",
    status: "Running",
    done: 0,
    total: 1,
    pins: [{ label: "Workflow config", value: "v3" }],
    scores: [],
    baselineScore: 0.9,
    items: [],
  },
];

export const settings: Settings = {
  observations: [
    { id: "ob-1", text: "Prefers reports with a short summary first, then findings by section.", date: "2026-12-20", threadId: "reports" },
    { id: "ob-2", text: "Active clients include Northline; current project is the Northline rebrand.", date: "2026-12-22", threadId: "onboarding" },
    { id: "ob-3", text: "Wants sources next to every claim, not collected at the end.", date: "2026-12-23", threadId: "onboarding" },
  ],
  models: [
    { agent: "Chat agent", model: "gpt-5.2" },
    { agent: "Master Research agent", model: "gpt-5.2" },
    { agent: "Prompt Enhancer", model: "gpt-5.2-mini" },
    { agent: "Section Researcher", model: "gpt-5.2-mini" },
    { agent: "Report Writer", model: "gpt-5.2" },
    { agent: "Rubric Grader", model: "gpt-5.2-mini" },
    { agent: "Knowledge Curator", model: "gpt-5.2-mini" },
  ],
  monthlyBudget: 150,
  alertThreshold: 0.8,
  spend: 104.6,
  user: "pwdesignhtx",
  agentUrl: "http://localhost:4111",
  agentHealthy: false,
};

export const modelOptions = ["gpt-5.2", "gpt-5.2-mini", "claude-sonnet-4.5", "claude-haiku-4.5"];
export const clients = ["Internal", "Northline"];
export const collections = ["Runbooks", "Standards", "Briefs", "Templates"];
