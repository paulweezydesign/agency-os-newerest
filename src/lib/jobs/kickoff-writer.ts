import type { PlannedTask } from "./schemas";

export type KickoffDocument = { title: string; body: string };

/**
 * The model calls the kickoff makes. Each one only returns text; the kickoff
 * service decides what is saved.
 */
export type KickoffWriter = {
  /** The Tech Lead's brief for the job. */
  writeBrief: (input: { projectName: string; description: string }) => Promise<KickoffDocument>;
  /** A draft SOW, built on the brief. */
  writeSow: (input: {
    projectName: string;
    description: string;
    brief: KickoffDocument;
  }) => Promise<KickoffDocument>;
  /** The Project Manager's Tasks for the approved SOW. */
  planTasks: (input: { projectName: string; sow: KickoffDocument }) => Promise<PlannedTask[]>;
};
