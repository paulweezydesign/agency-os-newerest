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
    <Text style={[styles.text, role === "user" ? styles.userText : styles.assistantText]}>{text}</Text>
    {footer}
  </View>
);

const styles = StyleSheet.create({
  bubble: { padding: 14, borderRadius: 16, maxWidth: "85%", gap: 10 },
  user: {
    alignSelf: "flex-end",
    backgroundColor: "#1f4ed8",
    borderBottomRightRadius: 4,
  },
  assistant: {
    alignSelf: "flex-start",
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e4e4df",
    borderBottomLeftRadius: 4,
  },
  text: { fontSize: 15, lineHeight: 23 },
  userText: { color: "#ffffff" },
  assistantText: { color: "#20201d" },
});
