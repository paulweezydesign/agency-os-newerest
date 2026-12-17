"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { readEmailPayload } from "@/lib/policy-gates/effects";
import { getPolicyGateService } from "@/lib/policy-gates/get-policy-gate-service";
import { InvalidPolicyGateEffectError } from "@/lib/policy-gates/policy-gate-service";
import {
  handleDecidePolicyGate,
  handleRequestPolicyGate,
} from "@/lib/policy-gates/policy-gates-api";
import {
  decisionChangesQueue,
  describeDecisionResult,
  type PolicyGateActionState,
} from "./gate-display";

const readField = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

export const requestClientEmailGateAction = async (
  _prev: PolicyGateActionState,
  formData: FormData,
): Promise<PolicyGateActionState> => {
  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const payload = {
    to: readField(formData, "to").trim(),
    subject: readField(formData, "subject"),
    body: readField(formData, "body"),
  };
  // The same check approval makes, so a gate that could never be sent is not queued.
  try {
    readEmailPayload(payload);
  } catch (error) {
    if (error instanceof InvalidPolicyGateEffectError) return { error: error.reason };
    throw error;
  }

  const service = await getPolicyGateService();
  const result = await handleRequestPolicyGate({
    session,
    service,
    body: {
      actionType: "client_email",
      payload,
      projectId: readField(formData, "projectId").trim() || undefined,
    },
  });

  if (result.status === 201) {
    revalidatePath("/dashboard/policy-gates");
    revalidatePath("/dashboard");
    return { success: "Email queued for approval. Nothing is sent until it is approved." };
  }

  return {
    error: "error" in result.body ? result.body.error : "Unable to queue the email.",
  };
};

export const decidePolicyGateAction = async (
  gateId: string,
  decision: "approve" | "deny" | "recover",
): Promise<PolicyGateActionState> => {
  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getPolicyGateService();
  const result = await handleDecidePolicyGate({
    session,
    service,
    gateId,
    body: { decision },
  });

  if (decisionChangesQueue(result.status)) {
    revalidatePath("/dashboard/policy-gates");
  }
  if (result.status === 200) {
    revalidatePath("/dashboard");
  }

  return describeDecisionResult(decision, result);
};
