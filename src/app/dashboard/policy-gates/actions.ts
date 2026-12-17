"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { fieldErrorSummary, type FieldErrors } from "@/lib/forms/field-errors";
import { emailPayloadFieldErrors } from "@/lib/policy-gates/effects";
import { getPolicyGateService } from "@/lib/policy-gates/get-policy-gate-service";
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

export type ClientEmailActionState = PolicyGateActionState & {
  /** What is wrong with each refused field, shown next to it. */
  fieldErrors?: FieldErrors;
};

export const requestClientEmailGateAction = async (
  _prev: ClientEmailActionState,
  formData: FormData,
): Promise<ClientEmailActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const payload = {
    to: readField(formData, "to").trim(),
    subject: readField(formData, "subject"),
    body: readField(formData, "body"),
  };
  // The same check approval makes, so a gate that could never be sent is not queued.
  const fieldErrors = emailPayloadFieldErrors(payload);
  if (Object.keys(fieldErrors).length > 0) {
    return { error: fieldErrorSummary(fieldErrors), fieldErrors };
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
