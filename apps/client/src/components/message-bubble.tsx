import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { colors } from "@/lib/theme";

type MessageBubbleProps = {
  role: "user" | "assistant";
  text: string;
  /** Citation chips and score badges rendered under the text */
  footer?: ReactNode;
};

export const MessageBubble = ({ role, text, footer }: MessageBubbleProps) => (
  <View style={[styles.bubble, role === "user" ? styles.user : styles.assistant]}>
    <Text style={styles.text}>{text}</Text>
    {footer}
  </View>
);

const styles = StyleSheet.create({
  bubble: { padding: 12, borderRadius: 12, maxWidth: "85%", gap: 8, borderWidth: 1, borderColor: colors.border },
  user: { alignSelf: "flex-end", backgroundColor: colors.accentSoft, borderColor: colors.accent },
  assistant: { alignSelf: "flex-start", backgroundColor: colors.surface },
  text: { color: colors.text, fontSize: 15, lineHeight: 22 },
});
