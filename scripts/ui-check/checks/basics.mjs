import { installDom } from "./dom.mjs";

function measure() {
  const { ignored, visible, selector, squash } = window.__uiCheck;
  const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')]
    .filter(element => !ignored(element) && visible(element))
    .map(element => ({
      level: Number(element.getAttribute("aria-level") ?? element.localName.slice(1)),
      text: squash(element.textContent).slice(0, 80),
      selector: selector(element),
    }));
  return {
    title: document.title.trim(),
    lang: document.documentElement.lang.trim(),
    mains: document.querySelectorAll('main, [role="main"]').length,
    headings,
  };
}

/** Title, language, main landmark, one h1, and heading levels that do not skip. */
export async function checkBasics(page) {
  await installDom(page);
  const { headings, ...found } = await page.evaluate(measure);
  const skips = headings
    .map((heading, index) => ({ ...heading, after: index ? headings[index - 1].level : 0 }))
    .filter(heading => heading.level > heading.after + 1);
  return { ...found, h1: headings.filter(heading => heading.level === 1).length, headings, skips };
}
