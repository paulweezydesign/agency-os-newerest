import { useLocalSearchParams } from "expo-router";

import { PlaceholderScreen } from "@/components/placeholder-screen";

const ResearchRunScreen = () => {
  const { runId } = useLocalSearchParams<{ runId: string }>();
  return <PlaceholderScreen title={`Research run ${runId}`} note="Live step, section status and each attempt's score." />;
};

export default ResearchRunScreen;
