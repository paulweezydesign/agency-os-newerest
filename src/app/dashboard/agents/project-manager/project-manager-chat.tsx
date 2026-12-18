"use client";

import { ChatPanel } from "../chat-panel";

export const PROJECT_MANAGER_SUGGESTIONS = [
  "Find the Project for the Client ",
  "Create the Tasks from the brief for the Project ",
  "List the open Tasks for the Project ",
  "Open a pull request for the Task ",
];

export const ProjectManagerChat = () => (
  <ChatPanel
    url="/api/agents/project-manager/chat"
    storageKey="agencyos:chat:project-manager"
    agentLabel="Project Manager"
    emptyText="Ask the Project Manager to find a Project, read its brief, or list and create Tasks. It plans and organizes the work; it does not do the deliverables itself."
    suggestions={PROJECT_MANAGER_SUGGESTIONS}
  />
);
