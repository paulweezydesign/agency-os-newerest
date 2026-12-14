import { installDom } from "./dom.mjs";

// WCAG 2.5.8 Target Size (Minimum).
const TARGET = 24;

function measure({ targets, target }) {
  const { ignored, visible, interactive, describe } = window.__uiCheck;
  const root = document.documentElement;
  const width = root.clientWidth;
  const elements = [...document.body.querySelectorAll("*")].filter(element => !ignored(element) && visible(element));
  const scrolls = element => {
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      if (["auto", "scroll"].includes(getComputedStyle(node).overflowX)) return true;
    }
    return false;
  };
  // Screen-reader-only text is clipped to one pixel on purpose.
  const clipped = element => getComputedStyle(element).clip !== "auto" || getComputedStyle(element).clipPath !== "none";
  const beyond = elements.filter(element => {
    const box = element.getBoundingClientRect();
    return (box.right > width + 1 || box.left < -1) && !clipped(element) && !scrolls(element);
  });
  const cutOff = beyond.filter(element => !beyond.some(other => other !== element && other.contains(element))).map(element => {
    const box = element.getBoundingClientRect();
    return { ...describe(element), left: Math.round(box.left), right: Math.round(box.right) };
  });

  // At the end of the page nothing can be scrolled out from under a fixed element.
  // Controls count by their box, text by the boxes of its lines.
  window.scrollTo(0, root.scrollHeight);
  const boxesOf = element => {
    if (element.matches("a, button, input, select, textarea, summary")) return [element.getBoundingClientRect()];
    return [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()).flatMap(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()];
    });
  };
  const underFixed = elements.filter(element => getComputedStyle(element).position === "fixed").flatMap(layer => {
    const top = layer.getBoundingClientRect();
    return elements.filter(element => !layer.contains(element) && !element.contains(layer)).flatMap(element => {
      const overlaps = boxesOf(element).map(box => [
        Math.min(box.right, top.right) - Math.max(box.left, top.left),
        Math.min(box.bottom, top.bottom) - Math.max(box.top, top.top),
      ]).filter(([overlapWidth, overlapHeight]) => overlapWidth > 1 && overlapHeight > 1);
      return overlaps.length
        ? [{ ...describe(element), under: describe(layer), overlap: `${Math.round(overlaps[0][0])}x${Math.round(overlaps[0][1])}` }]
        : [];
    });
  });
  window.scrollTo(0, 0);

  const smallTargets = !targets ? [] : interactive().flatMap(element => {
    const box = element.getBoundingClientRect();
    if (box.width >= target && box.height >= target) return [];
    // A link inside a sentence is exempt from the 24 px minimum. It is in a
    // sentence when text of its own parent runs on the same line.
    const inline = element.localName === "a" && getComputedStyle(element).display.startsWith("inline")
      && [...element.parentElement.childNodes].some(node => node.nodeType === Node.TEXT_NODE && /[a-z0-9]/i.test(node.textContent));
    return [{ ...describe(element), width: Math.round(box.width), height: Math.round(box.height), inline }];
  });

  return { width, documentWidth: Math.max(root.scrollWidth, document.body.scrollWidth), cutOff, underFixed, smallTargets };
}

/**
 * Horizontal overflow, elements cut off by the viewport or lying under a fixed
 * element, and (with `targets`) tap targets smaller than 24 by 24 CSS px.
 */
export async function checkLayout(page, { targets = false } = {}) {
  await installDom(page);
  const found = await page.evaluate(measure, { targets, target: TARGET });
  return { ...found, overflow: found.documentWidth > found.width };
}

/** The same overflow measurement at another width, leaving the viewport as it was. */
export async function checkOverflowAt(page, width) {
  const before = page.viewportSize();
  await page.setViewportSize({ width, height: before.height });
  const { documentWidth, cutOff, overflow } = await checkLayout(page);
  await page.setViewportSize(before);
  return { width, documentWidth, overflow, cutOff };
}
