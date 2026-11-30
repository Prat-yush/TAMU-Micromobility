/**
 * components/ui.js
 *
 * The page furniture the map controls are built from: elements and
 * legends.
 */

/**
 * Creates an element with an optional class and inner HTML.
 *
 * @param {string} tag Tag name.
 * @param {string|null} className Class attribute, or null for none.
 * @param {string} [html] Inner HTML.
 * @returns {HTMLElement} The new element.
 */
function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html != null) node.innerHTML = html;
  return node;
}

/**
 * Builds a legend from a list of swatch descriptions.
 *
 * @param {Array<Object>} items Each with `label`, `color` and optional
 *     `shape` ("line", "dot", "ring", "ring-dashed" or "square", default
 *     "square").
 * @returns {HTMLElement} The legend.
 */
function legend(items) {
  const node = el("div", "legend");

  items.forEach((item) => {
    const entry = el("span", "it");
    const shape = item.shape || "square";
    const swatch =
      shape === "line"
        ? `<svg width="16" height="10" aria-hidden="true"><line x1="0" y1="5" x2="16" y2="5" style="stroke:${item.color};stroke-width:3"/></svg>`
        : shape === "dot"
        ? `<svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5" style="fill:${item.color}"/></svg>`
        : shape === "ring" || shape === "ring-dashed"
        ? `<svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" style="fill:none;stroke:${item.color};stroke-width:2${
            shape === "ring-dashed" ? ";stroke-dasharray:3 2" : ""
          }"/></svg>`
        : `<svg width="12" height="12" aria-hidden="true"><rect width="12" height="12" rx="2" style="fill:${item.color}"/></svg>`;
    entry.innerHTML = `${swatch}${item.label}`;
    node.append(entry);
  });

  return node;
}

/** Formats a whole number with thousands separators. */
const formatCount = d3.format(",");
