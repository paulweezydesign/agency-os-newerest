type Fields = Record<string, unknown>;

export type WorkerLog = {
  info: (message: string, fields?: Fields) => void;
  warn: (message: string, fields?: Fields) => void;
  error: (message: string, fields?: Fields) => void;
};

/** One JSON object per line on stdout or stderr, for the host's log drain. */
export const createJsonLog = (base: Fields = {}): WorkerLog => {
  const write = (level: "info" | "warn" | "error") => (message: string, fields: Fields = {}) => {
    const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...base, ...fields });
    if (level === "info") console.log(line);
    else console.error(line);
  };
  return { info: write("info"), warn: write("warn"), error: write("error") };
};

export const silentLog: WorkerLog = { info: () => {}, warn: () => {}, error: () => {} };
