/**
 * app.js
 *
 * Wires the dashboard together: the map and the render loop. The map
 * reads STATE and calls back into here, and one render redraws it.
 */

/** The loaded datasets, set once on startup. */
let DATA = null;

/** Starts the dashboard. */
async function start() {
  const main = document.querySelector("#main");
  main.innerHTML = '<p class="loading">Loading campus data…</p>';

  try {
    DATA = await loadData();
  } catch (error) {
    main.innerHTML =
      '<p class="loading">Could not load the data files. ' +
      "The page reads them over HTTP, so it needs to be served rather than " +
      "opened from the filesystem.</p>";
    throw error;
  }

  const mapHost = buildDashboard(main);
  createCampusMap(mapHost, DATA, render);
  render();
}

/** Redraws the map layers for the current state. */
function render() {
  const context = {
    data: DATA,
    counts: countRides(DATA, STATE),
    incidentCounts: incidentsByZone(DATA, STATE),
    selectZone,
  };

  updateCampusMap(context);
}

/**
 * Selects or clears the cross-filtered zone.
 *
 * Clicking the zone that is already selected clears it, so a reader can
 * undo a cross-filter with the same gesture that set it.
 *
 * @param {string} zoneId The zone to select.
 */
function selectZone(zoneId) {
  STATE.zoneId = STATE.zoneId === zoneId ? null : zoneId;
  render();
}

start();
