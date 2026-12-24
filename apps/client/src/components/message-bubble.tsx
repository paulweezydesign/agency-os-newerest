import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

type MessageBubbleProps = {
  role: "user" | "assistant";
  text: string;
  /** Citation chips and score badges rendered under the text */
  footer?: ReactNode;
};

export const MessageBubble = ({ role, text, footer }: MessageBubbleProps) => (
  <View style={[styles.bubble, role === "user" ? styles.user : styles.assistant]}>
    <Text>{text}</Text>
    {footer}
  </View>
);

const styles = StyleSheet.create({
  bubble: { padding: 12, borderRadius: 12, maxWidth: "85%", gap: 8 },
  user: { alignSelf: "flex-end", backgroundColor: "#e8f0fe" },
  assistant: { alignSelf: "flex-start", backgroundColor: "#f3f3f3" },
});
