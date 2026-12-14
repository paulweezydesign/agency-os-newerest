import { VIEWPORTS } from "./config.mjs";
import { watchPage } from "./checks/console.mjs";
import { themeButton } from "./page-check.mjs";

/** One browser context with one page, signed in as `user` or as nobody. */
async function openSession(browser, url, user) {
  const context = await browser.newContext({ viewport: VIEWPORTS.desktop });
  const page = await context.newPage();
  // A page is compiled on its first visit, which can take a while.
  page.setDefaultTimeout(60000);
  const events = await watchPage(page, url);
  if (user) {
    await page.goto(`${url}/signin`);
    await hydrated(page);
    await page.locator('input[name="email"]').fill(user.email);
    await page.locator('input[name="password"]').fill(user.password);
    await page.locator('form:has(input[name="password"]) button[type="submit"]').click();
    await page.waitForURL(target => !target.pathname.startsWith("/signin"));
    // The redirect after sign-in is still loading; a navigation started now would be cancelled by it.
    await hydrated(page);
    await page.waitForLoadState("networkidle");
  }
  const send = async (method, path, data) => {
    const response = await context.request.fetch(url + path, { method, data });
    if (!response.ok()) throw new Error(`${method} ${path} answered ${response.status()}: ${(await response.text()).slice(0, 200)}`);
    return response.json();
  };
  return { context, page, events, post: (path, data) => send("POST", path, data), patch: (path, data) => send("PATCH", path, data) };
}

// The theme button is rendered only after React has taken over the page. Before
// that, a form would be sent by the browser itself instead of by the app.
export const hydrated = page => themeButton(page).waitFor();

/**
 * What page states work with: the three people (visitor, operator, client), each
 * signed in on first use, the operator's API calls, and the ids of created data.
 */
export function createWorld({ browser, url, seed }) {
  const sessions = new Map();
  const world = {
    url,
    seed,
    data: {},
    session(role) {
      if (!sessions.has(role)) sessions.set(role, openSession(browser, url, role === "visitor" ? null : seed[role]));
      return sessions.get(role);
    },
    post: async (path, data) => (await world.session("operator")).post(path, data),
    patch: async (path, data) => (await world.session("operator")).patch(path, data),
    async close() {
      for (const session of sessions.values()) await session.then(opened => opened.context.close()).catch(() => undefined);
    },
  };
  return world;
}
