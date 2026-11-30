/**
 * sections/dashboard.js
 *
 * The one-screen dashboard: the campus map fills everything below the
 * title bar.
 */

/**
 * Builds the dashboard frame: a single host for the map.
 *
 * @param {HTMLElement} main The main element.
 * @returns {HTMLElement} The element the map draws into.
 */
function buildDashboard(main) {
  main.innerHTML = "";

  const frame = el("section", "dash-map");
  frame.setAttribute("aria-label", "Campus map");
  const mapHost = el("div", "map-host");
  frame.append(mapHost);
  main.append(frame);

  return mapHost;
}
