import { useLocalSearchParams } from "expo-router";

import { PlaceholderScreen } from "@/components/placeholder-screen";

const LibraryDocumentScreen = () => {
  const { docId } = useLocalSearchParams<{ docId: string }>();
  return <PlaceholderScreen title={`Document ${docId}`} note="Metadata, versions and download." />;
};

export default LibraryDocumentScreen;
