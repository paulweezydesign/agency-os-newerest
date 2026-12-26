import type {
  ArtifactBriefUpdateRecord,
  ArtifactCreateRecord,
  ArtifactRepository,
} from "./artifact-repository";
import { getProjectArtifactModel } from "./artifact-model";
import type { ArtifactKind, ProjectArtifact, StructuredBrief } from "./schemas";

const toArtifact = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  projectId: string;
  kind: ArtifactKind;
  title: string;
  body: string;
  structuredBrief?: Partial<Record<keyof StructuredBrief, string[] | null>> | null;
  createdAt: Date;
}): ProjectArtifact => {
  const structuredBrief: StructuredBrief | undefined = doc.structuredBrief
    ? {
        objectives: doc.structuredBrief.objectives ?? [],
        deliverables: doc.structuredBrief.deliverables ?? [],
        constraints: doc.structuredBrief.constraints ?? [],
        assumptions: doc.structuredBrief.assumptions ?? [],
        risks: doc.structuredBrief.risks ?? [],
        unansweredQuestions: doc.structuredBrief.unansweredQuestions ?? [],
      }
    : undefined;
  return {
    id: doc._id.toString(),
    tenantId: doc.tenantId,
    projectId: doc.projectId,
    kind: doc.kind,
    title: doc.title,
    body: doc.body,
    ...(structuredBrief ? { structuredBrief } : {}),
    createdAt: doc.createdAt.toISOString(),
  };
};

export const createMongooseArtifactRepository = (): ArtifactRepository => ({
  create: async (input: ArtifactCreateRecord) => {
    const model = getProjectArtifactModel();
    const doc = await model.create(input);
    return toArtifact(doc);
  },
  listByTenantAndProject: async (tenantId, projectId) => {
    const model = getProjectArtifactModel();
    const docs = await model
      .find({ tenantId, projectId })
      .sort({ createdAt: -1 })
      .exec();
    return docs.map(toArtifact);
  },
  getByTenantAndId: async (tenantId, id) => {
    const model = getProjectArtifactModel();
    if (!id.match(/^[a-f\d]{24}$/i)) {
      return null;
    }
    const doc = await model.findOne({ _id: id, tenantId }).exec();
    return doc ? toArtifact(doc) : null;
  },
  updateBriefByTenantAndId: async (input: ArtifactBriefUpdateRecord) => {
    const model = getProjectArtifactModel();
    if (!input.artifactId.match(/^[a-f\d]{24}$/i)) {
      return null;
    }
    const doc = await model
      .findOneAndUpdate(
        {
          _id: input.artifactId,
          tenantId: input.tenantId,
          projectId: input.projectId,
          kind: "brief",
        },
        {
          $set: {
            title: input.title,
            body: input.body,
            structuredBrief: input.structuredBrief,
          },
        },
        { new: true, runValidators: true },
      )
      .exec();
    return doc ? toArtifact(doc) : null;
  },
});
