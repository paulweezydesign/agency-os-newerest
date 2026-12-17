"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { handleCreateClient } from "@/lib/clients/clients-api";
import { getClientService } from "@/lib/clients/get-client-service";

export type CreateClientActionState = {
  error?: string;
};

export const createClientAction = async (
  _prev: CreateClientActionState,
  formData: FormData,
): Promise<CreateClientActionState> => {
  const session = toAuthSession(await auth());
  // Refuse before opening storage, as the API routes do; the handler checks again.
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

  const message =
    "error" in result.body ? result.body.error : "Unable to create client";
  return { error: message };
};
