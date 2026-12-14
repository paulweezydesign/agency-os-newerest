// Helpers the checks share inside the page. installDom serialises this function
// into the page, so it cannot use anything from this module.
function helpers() {
  if (window.__uiCheck) return;

  // Next's development indicator and error overlay live in this element. They are
  // not part of the app, so every check leaves it out.
  const ignored = element => Boolean(element.closest("nextjs-portal"));

  const selector = element => {
    const parts = [];
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      if (node.id) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
      const twins = node.parentElement ? [...node.parentElement.children].filter(child => child.localName === node.localName) : [];
      parts.unshift(twins.length > 1 ? `${node.localName}:nth-of-type(${twins.indexOf(node) + 1})` : node.localName);
    }
    return parts.join(" > ");
  };

  const squash = text => (text ?? "").replace(/\s+/g, " ").trim();

  // The element's own tag with its text, without its children's markup.
  const snippet = element => {
    const html = element.cloneNode(false).outerHTML;
    const text = squash(element.textContent).slice(0, 80);
    return (text ? html.replace(/<\/[^>]+>$/, close => text + close) : html).slice(0, 300);
  };

  const describe = element => ({
    selector: selector(element),
    snippet: snippet(element),
    classes: typeof element.className === "string" ? element.className : "",
    text: squash(element.textContent).slice(0, 120),
  });

  const visible = element => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && element.checkVisibility({ checkVisibilityCSS: true });
  };

  // The browser converts any CSS colour (oklch, color-mix, names) to sRGB for us.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const pixel = colour => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = colour;
    context.fillRect(0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data;
  };
  const colours = new Map();
  const rgba = colour => {
    if (!colours.has(colour)) {
      const alpha = pixel(colour)[3] / 255;
      // Read the channels from an opaque copy: a translucent pixel rounds them.
      const [red, green, blue] = alpha > 0 ? pixel(`rgb(from ${colour} r g b / 1)`) : [0, 0, 0];
      colours.set(colour, [red, green, blue, Math.round(alpha * 1000) / 1000]);
    }
    return colours.get(colour);
  };

  // The background layers behind an element, topmost first, or null when one of
  // them is an image and the colour cannot be known.
  const backdrop = start => {
    const layers = [];
    for (let node = start; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") return null;
      const colour = rgba(style.backgroundColor);
      if (colour[3] > 0) layers.push(colour);
      if (colour[3] === 1) return layers;
    }
    const dark = getComputedStyle(document.documentElement).colorScheme.includes("dark");
    return [...layers, dark ? [18, 18, 18, 1] : [255, 255, 255, 1]];
  };

  const NATIVE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable=""], [contenteditable="true"]';
  const WIDGETS = ["button", "link", "checkbox", "switch", "tab", "menuitem", "option", "radio", "combobox", "textbox"]
    .map(role => `[role="${role}"]`).join(", ");
  // React keeps an element's props on the element; onClick there means a click handler.
  const reactClick = element => Object.keys(element)
    .some(key => key.startsWith("__reactProps$") && typeof element[key]?.onClick === "function");
  const clickable = element => element.hasAttribute("onclick") || reactClick(element);
  const disabled = element => element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";

  /** Everything a pointer user can operate: controls, widgets, and anything with a click handler. */
  const interactive = () => [...document.body.querySelectorAll("*")].filter(element => {
    if (ignored(element) || !visible(element) || disabled(element)) return false;
    if (element.matches(NATIVE) || element.matches(WIDGETS) || clickable(element)) return true;
    return element.hasAttribute("tabindex") && element.tabIndex >= 0;
  });

  window.__uiCheck = { ignored, selector, snippet, describe, squash, visible, rgba, backdrop, interactive };
}

export const installDom = page => page.evaluate(helpers);

// Hides Next's development indicator and stops transitions, so a style read right
// after a focus or theme change is the final one.
const QUIET = "nextjs-portal{display:none!important}*,*::before,*::after{transition:none!important;scroll-behavior:auto!important}";

export const quietPage = page => page.evaluate(css => {
  if (document.getElementById("ui-check-quiet")) return;
  const style = document.createElement("style");
  style.id = "ui-check-quiet";
  style.textContent = css;
  document.head.append(style);
}, QUIET);
