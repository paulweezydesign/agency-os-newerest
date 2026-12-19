"use client";

import { ChatPanel, agentChatUrls, chatStorageKey } from "../chat-panel";

export const PROJECT_MANAGER_SUGGESTIONS = [
  "Find the Project for the Client ",
  "Create the Tasks from the brief for the Project ",
  "List the open Tasks for the Project ",
  "Open a pull request for the Task ",
];

export const ProjectManagerChat = ({ userId }: { userId: string }) => (
  <ChatPanel
    {...agentChatUrls("project-manager")}
    storageKey={chatStorageKey(userId, "project-manager")}
    agentLabel="Project Manager"
    emptyText="Ask the Project Manager to find a Project, read its brief, or list and create Tasks. It plans and organizes the work; it does not do the deliverables itself."
    suggestions={PROJECT_MANAGER_SUGGESTIONS}
  />
);
