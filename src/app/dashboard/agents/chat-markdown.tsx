import { Fragment, type ReactNode } from "react";

/**
 * Renders the small slice of Markdown the agents write (headings, bold, italics,
 * inline code, code blocks, bullet and numbered lists, links) as React elements.
 * It never injects HTML, so a reply cannot run script in the dashboard.
 */

const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\n]+\*|_[^_\n]+_)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\))/g;

export const renderInline = (text: string, keyPrefix = "i"): ReactNode[] => {
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    if (start > last) {
      nodes.push(text.slice(last, start));
    }
    const key = `${keyPrefix}-${index++}`;
    const [whole, code, bold, italic, link, href] = match;
    if (code) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[0.85em]"
        >
          {code.slice(1, -1)}
        </code>,
      );
    } else if (bold) {
      nodes.push(
        <strong key={key} className="font-semibold">
          {renderInline(bold.slice(2, -2), key)}
        </strong>,
      );
    } else if (italic) {
      nodes.push(<em key={key}>{renderInline(italic.slice(1, -1), key)}</em>);
    } else if (link && href) {
      const label = link.slice(1, link.indexOf("]("));
      const external = href.startsWith("http");
      nodes.push(
        <a
          key={key}
          href={href}
          className="font-medium text-teal-800 underline underline-offset-2 hover:text-teal-950"
          {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
        >
          {label}
        </a>,
      );
    } else {
      nodes.push(whole);
    }
    last = start + whole.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
};

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; lines: string[] }
  | { kind: "list"; ordered: boolean; start: number; items: string[][] }
  | { kind: "code"; text: string };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*)$/;

export const parseBlocks = (source: string): Block[] => {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith("```")) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        body.push(lines[i]);
        i++;
      }
      i++; // closing fence (or end of a reply still streaming)
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }

    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      const items: string[][] = [];
      const start = numbered ? Number(numbered[1]) : 1;
      while (i < lines.length) {
        const current = lines[i];
        const item = ordered ? NUMBERED.exec(current) : BULLET.exec(current);
        if (item) {
          items.push([ordered ? item[2] : item[1]]);
          i++;
          continue;
        }
        // An indented line, or a nested bullet under a numbered item, belongs to the item above.
        if (current.trim() && /^\s+/.test(current) && items.length > 0) {
          items[items.length - 1].push(current.trim());
          i++;
          continue;
        }
        // A blank line between items keeps the list going.
        if (!current.trim()) {
          const next = lines[i + 1] ?? "";
          const continues = ordered ? NUMBERED.test(next) : BULLET.test(next);
          if (continues || (/^\s+\S/.test(next) && items.length > 0)) {
            i++;
            continue;
          }
        }
        break;
      }
      blocks.push({ kind: "list", ordered, start, items });
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !HEADING.test(lines[i]) &&
      !BULLET.test(lines[i]) &&
      !NUMBERED.test(lines[i]) &&
      !lines[i].trim().startsWith("```")
    ) {
      paragraph.push(lines[i]);
      i++;
    }
    blocks.push({ kind: "paragraph", lines: paragraph });
  }
  return blocks;
};

const ItemBody = ({ lines, keyPrefix }: { lines: string[]; keyPrefix: string }) => {
  const [first, ...rest] = lines;
  return (
    <>
      {renderInline(first, `${keyPrefix}-0`)}
      {rest.length > 0 ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-slate-700">
          {rest.map((line, index) => (
            <li key={index}>
              {renderInline(line.replace(/^[-*•]\s+/, ""), `${keyPrefix}-${index + 1}`)}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
};

export const ChatMarkdown = ({ text }: { text: string }) => (
  <div className="space-y-2 break-words">
    {parseBlocks(text).map((block, index) => {
      const key = `b${index}`;
      switch (block.kind) {
        case "heading":
          return (
            <p key={key} className="font-semibold text-slate-900">
              {renderInline(block.text, key)}
            </p>
          );
        case "code":
          return (
            <pre
              key={key}
              className="overflow-x-auto rounded-md bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
            >
              <code>{block.text}</code>
            </pre>
          );
        case "list": {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag
              key={key}
              start={block.ordered && block.start !== 1 ? block.start : undefined}
              className={`${block.ordered ? "list-decimal" : "list-disc"} space-y-1 pl-5`}
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <ItemBody lines={item} keyPrefix={`${key}-${itemIndex}`} />
                </li>
              ))}
            </ListTag>
          );
        }
        default:
          return (
            <p key={key}>
              {block.lines.map((line, lineIndex) => (
                <Fragment key={lineIndex}>
                  {lineIndex > 0 ? <br /> : null}
                  {renderInline(line, `${key}-${lineIndex}`)}
                </Fragment>
              ))}
            </p>
          );
      }
    })}
  </div>
);
