import { randomUUID } from "node:crypto";
import type { DesignReview, DesignReviewStatus } from "./schemas";

export type DesignReviewCreateRecord = {
  tenantId: string;
  projectId: string;
  title: string;
  assetUrl: string;
  figmaUrl?: string;
  figmaFileKey?: string;
  figmaFileName?: string;
  notes?: string;
};

/** A field left undefined keeps what is stored. */
export type DesignReviewPatch = {
  status: DesignReviewStatus;
  annotation?: string;
  decidedBy?: string;
  decidedAt?: string;
};

export type DesignReviewRepository = {
  create: (input: DesignReviewCreateRecord) => Promise<DesignReview>;
  listByProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<DesignReview[]>;
  getByTenantAndId: (
    tenantId: string,
    id: string,
  ) => Promise<DesignReview | null>;
  /**
   * Compare-and-set: applies the patch only while the stored status is one of
   * `expectedStatus`, and answers null when the review is missing or has moved
   * on, so two concurrent decisions cannot both win.
   */
  update: (
    tenantId: string,
    id: string,
    expectedStatus: readonly DesignReviewStatus[],
    patch: DesignReviewPatch,
  ) => Promise<DesignReview | null>;
};

export const createInMemoryDesignReviewRepository =
  (): DesignReviewRepository => {
    const reviews: DesignReview[] = [];
    const find = (tenantId: string, id: string) =>
      reviews.find((review) => review.tenantId === tenantId && review.id === id);

    return {
      create: async (input) => {
        const review: DesignReview = {
          id: randomUUID(),
          ...input,
          status: "pending",
          createdAt: new Date().toISOString(),
        };
        reviews.push(review);
        return { ...review };
      },
      listByProject: async (tenantId, projectId) =>
        reviews
          .filter(
            (review) =>
              review.tenantId === tenantId && review.projectId === projectId,
          )
          .map((review) => ({ ...review })),
      getByTenantAndId: async (tenantId, id) => {
        const review = find(tenantId, id);
        return review ? { ...review } : null;
      },
      update: async (tenantId, id, expectedStatus, patch) => {
        const review = find(tenantId, id);
        if (!review || !expectedStatus.includes(review.status)) {
          return null;
        }
        review.status = patch.status;
        if (patch.annotation !== undefined) {
          review.annotation = patch.annotation;
        }
        if (patch.decidedBy !== undefined) {
          review.decidedBy = patch.decidedBy;
        }
        if (patch.decidedAt !== undefined) {
          review.decidedAt = patch.decidedAt;
        }
        return { ...review };
      },
    };
  };
