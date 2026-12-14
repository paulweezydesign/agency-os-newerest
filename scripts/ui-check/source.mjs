import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const FOLDERS = ["src/app", "src/components"];
const SKIP = /\.test\.tsx?$|[\\/]api[\\/]/;

async function listFiles(folder) {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true });
  return entries.filter(entry => entry.isFile() && /\.(tsx?|css)$/.test(entry.name)).map(entry => path.join(entry.parentPath, entry.name));
}

/**
 * Finds the source line a problem most likely comes from, by the element's class
 * attribute and the texts around it. It is a search, not a proof: read the line before trusting it.
 */
export async function createSourceIndex(root) {
  const lines = [];
  for (const folder of FOLDERS) {
    for (const file of (await listFiles(path.join(root, folder))).sort()) {
      if (SKIP.test(file)) continue;
      const relative = path.relative(root, file).split(path.sep).join("/");
      (await readFile(file, "utf8")).split("\n").forEach((text, index) => lines.push({ file: relative, line: index + 1, text }));
    }
  }
  // The text can sit a few lines below the tag that carries the classes. How many, or 6 when it is not there.
  const REACH = 6;
  const distance = (index, phrases) => {
    const found = lines.slice(index, index + REACH).findIndex(line => line.file === lines[index].file && phrases.some(phrase => line.text.includes(phrase)));
    return found === -1 ? REACH : found;
  };

  const quoted = (line, classes) => ['"', "'", "`"].some(quote => line.includes(`${quote}${classes}${quote}`));

  /**
   * `hints` are texts that sit next to the element in the source: its own text, a placeholder, a field name.
   * @param {{ classes?: string, hints?: string[], url?: string }} problem
   * @returns {{ file: string, line: number } | null}
   */
  return function locate({ classes = "", hints = [], url = "" }) {
    const names = classes.split(/\s+/).filter(Boolean);
    const phrases = hints.flatMap(hint => {
      const words = hint.replace(/\s+/g, " ").trim();
      return [40, 24, 12].map(length => words.slice(0, length).trim()).filter(part => part.length >= 4);
    }).filter(part => lines.some(line => line.text.includes(part)));
    const indexes = lines.map((_, index) => index);
    let found = names.length ? indexes.filter(index => quoted(lines[index].text, classes.trim())) : [];
    if (!found.length && phrases.length) found = indexes.filter(index => lines[index].text.includes(phrases[0]));
    if (!found.length && names.length > 1) {
      const score = index => { const tokens = new Set(lines[index].text.split(/[\s"'`{}]+/)); return names.filter(name => tokens.has(name)).length; };
      const best = Math.max(...indexes.map(score));
      if (best >= Math.min(3, names.length)) found = indexes.filter(index => score(index) === best);
    }
    if (!found.length) return null;
    // Prefer the line closest to one of the hints, then the file whose path looks
    // like the page the problem was seen on (the same words, and a [parameter]
    // folder for each id in the address). A shared layout is not on that path.
    const segments = url ? new URL(url).pathname.split("/").filter(Boolean) : [];
    const words = segments.filter(segment => /^[a-z-]+$/.test(segment));
    const affinity = index => words.filter(word => lines[index].file.includes(`/${word}`)).length;
    const idGap = index => Math.abs((lines[index].file.match(/\[/g) ?? []).length - (segments.length - words.length));
    const [best] = found.sort((a, b) => distance(a, phrases) - distance(b, phrases) || affinity(b) - affinity(a) || idGap(a) - idGap(b) || a - b);
    return { file: lines[best].file, line: lines[best].line };
  };
}
