import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { getSessionContext } from "@/lib/auth/session-context";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { pilotEnabled } from "@/lib/operator-pilot/config";

export const pilotPageAccess = async () => {
  if (!pilotEnabled()) notFound();
  const session = toAuthSession(await auth());
  if (!session) redirect("/signin?callbackUrl=%2Fdashboard%2Foperator-pilot");
  const operator = getSessionContext(session);
  if (!operator) notFound();
  return operator;
};
