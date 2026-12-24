import { useLocalSearchParams } from "expo-router";

import { PlaceholderScreen } from "@/components/placeholder-screen";

const EvalExperimentScreen = () => {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <PlaceholderScreen title={`Experiment ${id}`} note="Scores per item and in aggregate, with version pins." />;
};

export default EvalExperimentScreen;
