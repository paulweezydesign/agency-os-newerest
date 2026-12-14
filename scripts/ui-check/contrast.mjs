// Colours are [red, green, blue, alpha] with channels 0-255 and alpha 0-1.
/** @typedef {number[]} Colour */

const linear = channel => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/**
 * WCAG relative luminance: https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
 * @param {Colour} colour
 */
export const luminance = ([red, green, blue]) =>
  0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);

/**
 * WCAG contrast ratio of two opaque colours, from 1 to 21.
 * @param {Colour} first
 * @param {Colour} second
 */
export const contrastRatio = (first, second) => {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
};

/**
 * One colour painted over an opaque one.
 * @param {Colour} top
 * @param {Colour} below
 * @returns {Colour}
 */
export const over = ([red, green, blue, alpha], [backRed, backGreen, backBlue]) => [
  red * alpha + backRed * (1 - alpha),
  green * alpha + backGreen * (1 - alpha),
  blue * alpha + backBlue * (1 - alpha),
  1,
];

/**
 * Background layers, topmost first and ending with an opaque one, as a single colour.
 * @param {Colour[]} layers
 */
export const flatten = layers => layers.reduceRight((below, layer) => over(layer, below));

const round = ratio => Math.round(ratio * 100) / 100;
const sameColour = (first, second) => first.every((value, index) => value === second[index]);
const outlineShows = ({ style, width, color }) => style !== "none" && width > 0 && color[3] > 0;
const sameOutline = (first, second) =>
  first.style === second.style && first.width === second.width && sameColour(first.color, second.color);
const sameShadow = (first, second) =>
  first.inset === second.inset && first.spread === second.spread && first.blur === second.blur && sameColour(first.color, second.color);

/**
 * What changes on an element when the keyboard focuses it.
 * `focused` and `unfocused` are its computed styles; `around` and `own` are the
 * background layers outside and inside it, or null when one is an image.
 * WCAG 1.4.11 asks 3:1 of the indicator against the colour next to it.
 * @typedef {{ outline: { style: string, width: number, offset: number, color: Colour }, shadows: { color: Colour, inset: boolean, x: number, y: number, blur: number, spread: number }[], border: { width: number, color: Colour }, background: Colour }} FocusStyle
 * @param {{ focused: FocusStyle, unfocused: FocusStyle, around: Colour[] | null, own: Colour[] | null }} styles
 * @returns {{ kind: "outline" | "box-shadow" | "border" | "background" | "none", contrast: number | null }}
 */
export function focusIndicator({ focused, unfocused, around, own }) {
  const against = (colour, layers) => {
    if (!layers) return null;
    const background = flatten(layers);
    return round(contrastRatio(over(colour, background), background));
  };
  if (outlineShows(focused.outline) && !(outlineShows(unfocused.outline) && sameOutline(focused.outline, unfocused.outline))) {
    // The browser's own "auto" ring is drawn in two colours, so it has no single contrast.
    if (focused.outline.style === "auto") return { kind: "outline", contrast: null };
    return { kind: "outline", contrast: against(focused.outline.color, focused.outline.offset < 0 ? own : around) };
  }
  const shadow = focused.shadows.find(candidate => !unfocused.shadows.some(existing => sameShadow(candidate, existing)));
  if (shadow) return { kind: "box-shadow", contrast: against(shadow.color, shadow.inset ? own : around) };
  if (focused.border.width > 0 && !sameColour(focused.border.color, unfocused.border.color)) {
    return { kind: "border", contrast: against(focused.border.color, around) };
  }
  if (!sameColour(focused.background, unfocused.background)) return { kind: "background", contrast: against(focused.background, around) };
  return { kind: "none", contrast: null };
}
