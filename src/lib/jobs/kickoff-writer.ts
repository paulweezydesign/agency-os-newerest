import type { StructuredBrief } from "@/lib/project-artifacts/schemas";
import type { PlannedTask } from "./schemas";

export type KickoffDocument = {
  title: string;
  body: string;
  structuredBrief?: StructuredBrief;
};

/**
 * The model calls the kickoff makes. Each one only returns text; the kickoff
 * service decides what is saved.
 */
export type KickoffWriter = {
  /**
   * The Tech Lead's brief for the job. `clientNotes` is what the operator has
   * told the agents about this Project's Client, or null when nothing is noted.
   */
  writeBrief: (input: {
    projectName: string;
    description: string;
    clientNotes?: string | null;
  }) => Promise<KickoffDocument>;
  /** A draft SOW, built on the brief and the same Client notes. */
  writeSow: (input: {
    projectName: string;
    description: string;
    brief: KickoffDocument;
    clientNotes?: string | null;
  }) => Promise<KickoffDocument>;
  /** The Project Manager's Tasks for the approved SOW. */
  planTasks: (input: { projectName: string; sow: KickoffDocument }) => Promise<PlannedTask[]>;
};
