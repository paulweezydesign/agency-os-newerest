import { describe, expect, it } from "vitest";
import { contrastRatio, flatten, focusIndicator, luminance, over } from "../../../scripts/ui-check/contrast.mjs";

const WHITE = [255, 255, 255, 1];
const BLACK = [0, 0, 0, 1];
const PINK = [255, 20, 147, 1];
const CLEAR = [0, 0, 0, 0];

const plain = { outline: { style: "none", width: 0, offset: 0, color: BLACK }, shadows: [], border: { width: 1, color: [100, 100, 100, 1] }, background: WHITE };

describe("ui-check contrast math", () => {
  it("matches the WCAG reference values", () => {
    expect(luminance(WHITE)).toBeCloseTo(1, 5);
    expect(luminance(BLACK)).toBe(0);
    expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 5);
    expect(contrastRatio(WHITE, BLACK)).toBeCloseTo(21, 5);
    // #767676 on white is the well-known 4.54:1 boundary grey.
    expect(contrastRatio([118, 118, 118, 1], WHITE)).toBeCloseTo(4.54, 2);
    expect(contrastRatio([119, 119, 119, 1], WHITE)).toBeLessThan(4.5);
  });
  it("paints translucent colours over what is behind them", () => {
    expect(over([0, 0, 0, 0.5], WHITE)).toEqual([127.5, 127.5, 127.5, 1]);
    expect(over(CLEAR, WHITE)).toEqual(WHITE);
    expect(flatten([[255, 255, 255, 0.1], BLACK])).toEqual([25.5, 25.5, 25.5, 1]);
    expect(flatten([WHITE])).toEqual(WHITE);
  });
});

describe("ui-check focus indicator", () => {
  const around = [WHITE];
  const own = [WHITE];
  it("finds an outline that appears on focus and measures it against the colour around it", () => {
    const focused = { ...plain, outline: { style: "solid", width: 3, offset: 3, color: PINK } };
    const found = focusIndicator({ focused, unfocused: plain, around, own });
    expect(found.kind).toBe("outline");
    expect(found.contrast).toBeCloseTo(contrastRatio(PINK, WHITE), 1);
    expect(focusIndicator({ focused, unfocused: plain, around: [BLACK], own }).contrast).toBeGreaterThan(5);
  });
  it("reports nothing when focus changes nothing, or only keeps an outline that was already there", () => {
    expect(focusIndicator({ focused: plain, unfocused: plain, around, own })).toEqual({ kind: "none", contrast: null });
    const outlined = { ...plain, outline: { style: "solid", width: 1, offset: 0, color: BLACK } };
    expect(focusIndicator({ focused: outlined, unfocused: outlined, around, own }).kind).toBe("none");
    const invisible = { ...plain, outline: { style: "solid", width: 3, offset: 0, color: CLEAR } };
    expect(focusIndicator({ focused: invisible, unfocused: plain, around, own }).kind).toBe("none");
  });
  it("gives a faint outline a low contrast", () => {
    const focused = { ...plain, outline: { style: "solid", width: 2, offset: 2, color: [238, 238, 238, 1] } };
    expect(focusIndicator({ focused, unfocused: plain, around, own }).contrast).toBeLessThan(3);
  });
  it("has no single contrast for the browser's own ring or over an image", () => {
    const auto = { ...plain, outline: { style: "auto", width: 1, offset: 0, color: BLACK } };
    expect(focusIndicator({ focused: auto, unfocused: plain, around, own })).toEqual({ kind: "outline", contrast: null });
    const focused = { ...plain, outline: { style: "solid", width: 3, offset: 3, color: PINK } };
    expect(focusIndicator({ focused, unfocused: plain, around: null, own })).toEqual({ kind: "outline", contrast: null });
  });
  it("measures an inner outline or inset shadow against the control's own background", () => {
    const inner = { ...plain, outline: { style: "solid", width: 2, offset: -2, color: WHITE } };
    expect(focusIndicator({ focused: inner, unfocused: plain, around: [WHITE], own: [BLACK] }).contrast).toBeCloseTo(21, 1);
    const ring = { color: PINK, inset: true, x: 0, y: 0, blur: 0, spread: 2 };
    expect(focusIndicator({ focused: { ...plain, shadows: [ring] }, unfocused: plain, around: [WHITE], own: [BLACK] }))
      .toEqual({ kind: "box-shadow", contrast: Math.round(contrastRatio(PINK, BLACK) * 100) / 100 });
  });
  it("falls back to a shadow, then a border colour, then a background change", () => {
    const shadow = { color: PINK, inset: false, x: 0, y: 0, blur: 0, spread: 3 };
    const resting = { color: [0, 0, 0, 0.2], inset: false, x: 0, y: 1, blur: 2, spread: 0 };
    expect(focusIndicator({ focused: { ...plain, shadows: [resting, shadow] }, unfocused: { ...plain, shadows: [resting] }, around, own }).kind).toBe("box-shadow");
    expect(focusIndicator({ focused: { ...plain, shadows: [resting] }, unfocused: { ...plain, shadows: [resting] }, around, own }).kind).toBe("none");
    expect(focusIndicator({ focused: { ...plain, border: { width: 1, color: PINK } }, unfocused: plain, around, own }).kind).toBe("border");
    expect(focusIndicator({ focused: { ...plain, background: PINK }, unfocused: plain, around, own }).kind).toBe("background");
  });
});
