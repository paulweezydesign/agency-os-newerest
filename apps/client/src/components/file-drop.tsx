import { getDocumentAsync } from "expo-document-picker";
import { Pressable, StyleSheet, Text } from "react-native";

import { colors } from "@/lib/theme";
import type { PickedFile } from "@/utils/file-type";

type FileDropProps = {
  onFiles: (files: PickedFile[]) => void;
  multiple?: boolean;
  label?: string;
  disabled?: boolean;
};

/** Android: opens the system document picker. */
export const FileDrop = ({ onFiles, multiple = true, label = "Choose files", disabled = false }: FileDropProps) => {
  const pick = async () => {
    const result = await getDocumentAsync({ multiple, copyToCacheDirectory: true });
    if (result.canceled) return;
    onFiles(
      result.assets.map(({ uri, name, mimeType, size }) => ({ uri, name, mimeType, size })),
    );
  };

  return (
    <Pressable onPress={pick} style={[styles.button, disabled && styles.disabled]} accessibilityRole="button" disabled={disabled}>
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  button: { padding: 16, borderRadius: 8, borderWidth: 1, borderStyle: "dashed", borderColor: colors.border, alignItems: "center" },
  text: { color: colors.text },
  disabled: { opacity: 0.5 },
});
