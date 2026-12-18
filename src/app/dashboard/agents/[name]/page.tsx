import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { resolveDashboardAccess } from "@/lib/auth/dashboard-access";
import { getSessionContext } from "@/lib/auth/session-context";
import { getSpawnService } from "@/lib/agents/get-spawn-service";
import {
  isSeedTeammateRole,
  PROJECT_MANAGER_ROLE,
  rosterDisplayName,
  rosterRoleSummary,
} from "@/lib/agents/seed-roster";
import {
  agentNameFromSegment,
  getSpawnedTeammate,
} from "@/lib/agents/spawned-teammates";
import { getProjectService } from "@/lib/projects/get-project-service";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { AgentChat } from "../chat-panel";

export const dynamic = "force-dynamic";

type AgentPageProps = {
  params: Promise<{ name: string }>;
};

const AgentPage = async ({ params }: AgentPageProps) => {
  const name = agentNameFromSegment((await params).name);

  if (name === PROJECT_MANAGER_ROLE) {
    redirect("/dashboard/agents/project-manager");
  }

  const isSpawned = name.startsWith("spawned:");
  if (!isSeedTeammateRole(name) && !isSpawned) {
    notFound();
  }

  const authSession = toAuthSession(await auth());
  const context = getSessionContext(authSession);
  const access = resolveDashboardAccess(context);

  if (access.status === "redirect" || !context) {
    redirect(access.status === "redirect" ? access.to : "/signin");
  }

  let label: string;
  let summary: string;
  if (isSeedTeammateRole(name)) {
    label = rosterDisplayName(name);
    summary = rosterRoleSummary(name);
  } else {
    const specialist = await getSpawnedTeammate(context.tenantId, name, {
      spawnService: await getSpawnService(),
      projectService: await getProjectService(),
    });
    if (!specialist) {
      notFound();
    }
    label = specialist.specialization;
    summary = `Specialist on ${specialist.projectName}. The Project Manager brought them on because: ${specialist.justification}`;
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-6 py-10">
      <header className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.2em] text-teal-800">
            AgencyOS
          </p>
          <h1 className="mt-2 text-3xl font-semibold text-slate-900">{label}</h1>
          <p className="mt-2 text-slate-600">{summary}</p>
        </div>
        <Link
          href="/dashboard/agents"
          className="inline-flex h-8 items-center rounded-lg border border-slate-300 px-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Team
        </Link>
      </header>

      <AgentChat agentName={name} agentLabel={label} userId={context.userId} />
    </main>
  );
};

export default AgentPage;
