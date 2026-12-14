import { NARROW_WIDTH, VIEWPORTS } from "./config.mjs";
import { checkAxe } from "./checks/axe.mjs";
import { checkBasics } from "./checks/basics.mjs";
import { quietPage } from "./checks/dom.mjs";
import { checkKeyboard } from "./checks/keyboard.mjs";
import { checkLayout, checkOverflowAt } from "./checks/layout.mjs";

// A full-page screenshot draws a fixed element where the first screen ends, over the
// content there. The theme button is drawn at the end of the page instead, where it
// sits once the page is scrolled to the bottom. The layout checks measure it where it is.
const THEME_BUTTON_AT_END = "body { position: relative !important; } body > button.fixed { position: absolute !important; }";

export const themeButton = page => page.getByRole("button", { name: /^Switch to (light|dark) mode$/ });
const themeOf = page => page.evaluate(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"));

/** Switches theme the way a person does, with the app's own theme button. */
export async function setTheme(page, theme) {
  if (await themeOf(page) === theme) return;
  if (await themeButton(page).count()) {
    await themeButton(page).click();
  } else {
    // A page without the button (the self-test page) only has the class.
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
  }
  if (await themeOf(page) !== theme) throw new Error(`The page did not switch to the ${theme} theme`);
}

/**
 * Runs every check on the page as it is now, in one theme and one viewport.
 * The page is resized and its theme switched in place, so whatever the page
 * state shows (an error message, a filled form) stays on screen.
 */
export async function checkPage(page, { theme, viewport, screenshot }) {
  await page.setViewportSize(VIEWPORTS[viewport]);
  await quietPage(page);
  await setTheme(page, theme);
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    document.activeElement?.blur();
    window.scrollTo(0, 0);
    await document.fonts.ready;
  });
  if (screenshot) await page.screenshot({ path: screenshot, fullPage: true, animations: "disabled", style: THEME_BUTTON_AT_END });
  const phone = viewport === "phone";
  const axe = await checkAxe(page);
  const basics = await checkBasics(page);
  const layout = await checkLayout(page, { targets: phone });
  if (phone) layout.narrow = await checkOverflowAt(page, NARROW_WIDTH);
  const keyboard = await checkKeyboard(page);
  return { theme, viewport, url: page.url(), title: basics.title, axe, basics, layout, keyboard };
}
