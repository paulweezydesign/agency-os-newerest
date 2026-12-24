import { StyleSheet, Text } from "react-native";

/** Report pass mark from the plan: 0.90 on a 0 to 1 scale */
export const PASS_MARK = 0.9;

type ScoreBadgeProps = {
  label: string;
  score: number;
  passMark?: number;
};

export const ScoreBadge = ({ label, score, passMark = PASS_MARK }: ScoreBadgeProps) => (
  <Text style={[styles.badge, score >= passMark ? styles.pass : styles.fail]}>
    {label} {score.toFixed(2)}
  </Text>
);

const styles = StyleSheet.create({
  badge: { fontSize: 12, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, alignSelf: "flex-start", overflow: "hidden" },
  pass: { backgroundColor: "#dcfce7" },
  fail: { backgroundColor: "#fee2e2" },
});
