"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { refusedState, type FieldErrors } from "@/lib/forms/field-errors";
import { handleCreateClient } from "@/lib/clients/clients-api";
import { getClientService } from "@/lib/clients/get-client-service";

export type CreateClientActionState = {
  error?: string;
  /** What is wrong with each refused field, shown next to it. */
  fieldErrors?: FieldErrors;
};

export const createClientAction = async (
  _prev: CreateClientActionState,
  formData: FormData,
): Promise<CreateClientActionState> => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) return { error: accessError.body.error };
  const service = await getClientService();
  const result = await handleCreateClient({
    session,
    service,
    body: {
      name: String(formData.get("name") ?? ""),
      contactEmail: String(formData.get("contactEmail") ?? "").trim() || undefined,
    },
    headers: new Headers({ "x-correlation-id": randomUUID() }),
  });

  if (result.status === 201) {
    revalidatePath("/dashboard/clients");
    redirect(`/dashboard/clients/${result.body.id}`);
  }

  return refusedState(result.body, "Unable to create client");
};
