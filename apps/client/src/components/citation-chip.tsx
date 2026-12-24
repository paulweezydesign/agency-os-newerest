import { Pressable, StyleSheet, Text } from "react-native";

type CitationChipProps = {
  index: number;
  title: string;
  onPress: () => void;
};

export const CitationChip = ({ index, title, onPress }: CitationChipProps) => (
  <Pressable onPress={onPress} style={styles.chip} accessibilityRole="button" accessibilityLabel={`Source ${index}: ${title}`}>
    <Text style={styles.text}>[{index}] {title}</Text>
  </Pressable>
);

const styles = StyleSheet.create({
  chip: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: "#ececec", alignSelf: "flex-start" },
  text: { fontSize: 12 },
});
