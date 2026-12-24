import { useState } from "react";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
};

/** Chat state for one thread. Streaming over expo/fetch lands in the Spike phase. */
export const useChatStream = (threadId: string) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);

  return { threadId, messages, setMessages, streaming, setStreaming };
};
