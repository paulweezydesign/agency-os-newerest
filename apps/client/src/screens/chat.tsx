import { useLocalSearchParams } from "expo-router";

import { PlaceholderScreen } from "@/components/placeholder-screen";

const ChatScreen = () => {
  const { threadId } = useLocalSearchParams<{ threadId: string }>();
  return <PlaceholderScreen title={`Chat ${threadId}`} note="Streamed answers with citation chips and score badges." />;
};

export default ChatScreen;
