/** Short date for lists and version history, such as "Dec 19, 2026". */
export const formatDate = (value: string | Date, timeZone?: string): string =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).format(typeof value === "string" ? new Date(value) : value);
