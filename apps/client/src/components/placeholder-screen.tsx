import { StyleSheet, Text, View } from "react-native";

type PlaceholderScreenProps = {
  title: string;
  note?: string;
};

export const PlaceholderScreen = ({ title, note }: PlaceholderScreenProps) => (
  <View style={styles.container}>
    <Text style={styles.title}>{title}</Text>
    {note ? <Text style={styles.note}>{note}</Text> : null}
  </View>
);

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, gap: 8 },
  title: { fontSize: 22, fontWeight: "600" },
  note: { fontSize: 15, opacity: 0.7 },
});
