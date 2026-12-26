import { useState, type DragEvent } from "react";

import { colors } from "@/lib/theme";

import type { PickedFile } from "@/utils/file-type";

type FileDropProps = {
  onFiles: (files: PickedFile[]) => void;
};

const toPickedFiles = (list: FileList | null): PickedFile[] =>
  Array.from(list ?? []).map((file) => ({
    uri: URL.createObjectURL(file),
    name: file.name,
    mimeType: file.type || undefined,
    size: file.size,
    file,
  }));

/** Web: drag and drop, or click to open the file dialog. */
export const FileDrop = ({ onFiles }: FileDropProps) => {
  const [dragging, setDragging] = useState(false);

  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    onFiles(toPickedFiles(event.dataTransfer.files));
  };

  return (
    <label
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      style={{
        display: "block",
        padding: 24,
        borderRadius: 8,
        border: `1px dashed ${colors.border}`,
      color: colors.text,
        textAlign: "center",
        cursor: "pointer",
        background: dragging ? colors.accentSoft : "transparent",
      }}
    >
      Drop files here or click to choose
      <input
        type="file"
        multiple
        hidden
        onChange={(event) => onFiles(toPickedFiles(event.target.files))}
      />
    </label>
  );
};
