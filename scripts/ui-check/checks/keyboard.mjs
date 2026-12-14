import { focusIndicator } from "../contrast.mjs";
import { installAxe } from "./axe.mjs";
import { installDom } from "./dom.mjs";

// A date input keeps focus while Tab moves through its day, month and year
// fields, so one element may answer several presses before focus is called stuck.
const PRESSES_INSIDE_ONE_CONTROL = 8;

// Runs in the page: prepares the walk and leaves its two steps on window.
function startWalk() {
  const { ignored, visible, interactive, describe, backdrop, squash, rgba } = window.__uiCheck;
  const candidates = interactive();
  const fixed = [...document.body.querySelectorAll("*")]
    .filter(element => !ignored(element) && getComputedStyle(element).position === "fixed" && visible(element));
  const stops = [];

  const styleOf = element => {
    const style = getComputedStyle(element);
    const shadows = style.boxShadow === "none" ? [] : style.boxShadow.split(/,(?![^(]*\))/).map(part => {
      const [x = 0, y = 0, blur = 0, spread = 0] = [...part.matchAll(/(-?[\d.]+)px/g)].map(match => Number(match[1]));
      const colour = part.replace(/-?[\d.]+px/g, "").replace("inset", "").trim();
      return { color: rgba(colour), inset: part.includes("inset"), x, y, blur, spread };
    }).filter(shadow => shadow.color[3] > 0 && (shadow.x || shadow.y || shadow.blur || shadow.spread));
    return {
      outline: { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) || 0, offset: Number.parseFloat(style.outlineOffset) || 0, color: rgba(style.outlineColor) },
      shadows,
      border: { width: Number.parseFloat(style.borderTopWidth) || 0, color: rgba(style.borderTopColor) },
      background: rgba(style.backgroundColor),
    };
  };

  // How much of the focused element a fixed element (the theme button) covers.
  const coveredBy = element => {
    const box = element.getBoundingClientRect();
    for (const layer of fixed) {
      if (layer.contains(element) || element.contains(layer)) continue;
      const other = layer.getBoundingClientRect();
      const left = Math.max(box.left, other.left);
      const top = Math.max(box.top, other.top);
      const width = Math.min(box.right, other.right) - left;
      const height = Math.min(box.bottom, other.bottom) - top;
      if (width <= 1 || height <= 1) continue;
      const onTop = document.elementFromPoint(left + width / 2, top + height / 2);
      if (onTop && layer.contains(onTop)) return { by: describe(layer), share: Math.round(width * height / (box.width * box.height) * 100) / 100 };
    }
    return null;
  };

  // "outside" when focus left the page, "ignored" for Next's development
  // indicator, otherwise the index of the stop focus is on now.
  const record = () => {
    const element = document.activeElement;
    if (!element || element === document.body || element === document.documentElement) return "outside";
    if (ignored(element)) return "ignored";
    const known = stops.findIndex(stop => stop.element === element);
    if (known !== -1) return known;
    stops.push({ element, focused: styleOf(element), covered: coveredBy(element) });
    return stops.length - 1;
  };

  const end = () => {
    document.activeElement?.blur();
    window.scrollTo(0, 0);
    window.axe.setup(document.body);
    const named = element => ({
      ...describe(element),
      role: window.axe.commons.aria.getRole(element) ?? element.localName,
      name: squash(window.axe.commons.text.accessibleText(element)),
    });
    const reached = new Set(stops.map(stop => stop.element));
    // Tab stops on one radio button of a group; the arrow keys reach the others.
    const sameGroup = element => element.type === "radio" && element.name
      && stops.some(stop => stop.element.type === "radio" && stop.element.name === element.name && stop.element.form === element.form);
    const result = {
      order: stops.map(stop => ({
        ...named(stop.element),
        focused: stop.focused,
        unfocused: styleOf(stop.element),
        around: backdrop(stop.element.parentElement),
        own: backdrop(stop.element),
        covered: stop.covered,
      })),
      unreachable: candidates.filter(element => element.isConnected && !reached.has(element) && !sameGroup(element)).map(named),
    };
    window.axe.teardown();
    delete window.__uiCheckWalk;
    return result;
  };

  window.__uiCheckWalk = { record, end };
  // Tab continues from the last click or focus. Focusing a node at the very top
  // and removing it moves that starting point back to the top of the page.
  const top = document.createElement("span");
  top.tabIndex = -1;
  document.body.prepend(top);
  top.focus({ preventScroll: true });
  top.remove();
  window.scrollTo(0, 0);
}

/**
 * Walks the page with Tab from the top until focus is back at the first stop.
 * Reports the order, what Tab never reaches, stops without an accessible name,
 * whether focus got stuck, and the focus indicator of every stop.
 */
export async function checkKeyboard(page, { maxStops = 200 } = {}) {
  await installDom(page);
  await installAxe(page);
  await page.evaluate(startWalk);
  let complete = false;
  let stuck = false;
  let count = 0;
  let last = -1;
  let repeats = 0;
  let outside = 0;
  for (let presses = 0; count < maxStops && presses < maxStops * PRESSES_INSIDE_ONE_CONTROL; presses++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => window.__uiCheckWalk.record());
    if (stop === "ignored") continue;
    if (stop === "outside") {
      // Focus may pass through the browser's own controls once per round.
      if (++outside > 1) { complete = true; break; }
      continue;
    }
    if (stop === count) { count++; last = stop; repeats = 0; continue; }
    if (stop === last && count > 1 && ++repeats < PRESSES_INSIDE_ONE_CONTROL) continue;
    // Back at the first stop the round is complete. Anywhere else, focus loops.
    complete = stop === 0 && (last !== 0 || count === 1);
    stuck = !complete;
    break;
  }
  const { order, unreachable } = await page.evaluate(() => window.__uiCheckWalk.end());
  const stops = order.map(({ focused, unfocused, around, own, ...stop }) => ({ ...stop, indicator: focusIndicator({ focused, unfocused, around, own }) }));
  return {
    stops,
    complete,
    stuck,
    // An unfinished walk did not see the rest of the page, so "never reached" would be a guess.
    unreachable: complete ? unreachable : [],
    unnamed: stops.filter(stop => !stop.name).map(({ selector, snippet }) => ({ selector, snippet })),
  };
}
