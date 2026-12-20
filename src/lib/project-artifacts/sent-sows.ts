import { getPolicyGateModel } from "@/lib/policy-gates/policy-gate-model";

export type SentSowReader = {
  /**
   * The ids, among `artifactIds`, of the SOWs whose send reached the Client:
   * an Agent operator approved the SOW send and Resend accepted the email.
   */
  listSent: (tenantId: string, artifactIds: string[]) => Promise<string[]>;
};

export const createMongooseSentSowReader = (): SentSowReader => ({
  listSent: async (tenantId, artifactIds) => {
    // What the approval queue shows as "Sent through Resend". A dry run stores
    // no Resend email id, and a send whose outcome AgencyOS could not record
    // stays unknown even when Resend answered with one.
    const gates = await getPolicyGateModel()
      .find(
        {
          tenantId,
          actionType: "sow_send",
          status: "approved",
          effectStatus: "succeeded",
          "effectReference.provider": "resend",
          "payload.artifactId": { $in: artifactIds },
        },
        { "payload.artifactId": 1 },
      )
      .lean()
      .exec();
    const sent = gates.map((gate) => gate.payload.artifactId);
    return [...new Set(sent)].filter((id): id is string => typeof id === "string");
  },
});
