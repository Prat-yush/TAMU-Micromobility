/**
 * components/map.js
 *
 * The campus map that fills the dashboard: the OpenStreetMap basemap,
 * turned to square the campus grid with the screen and cropped to the
 * campus, with the data layers drawn on top. The map is built once and kept; a filter change
 * only redraws the overlays, so the reader's pan and zoom survive it.
 *
 * Layers are switched by the checkboxes on the map (STATE.mapLayers).
 */

/** The Leaflet map and its parts, set once by createCampusMap. */
const CAMPUS_MAP = {
  map: null,
  tiles: null,
  overlays: null,
  /** One canvas for every route line: thousands of SVG paths are slow. */
  routeRenderer: null,
  /** Building labels. They don't depend on filters, so they're built once. */
  labels: null,
  controls: null,
  legend: null,
  /** The shade outside the cropped area, redrawn when the panel resizes. */
  mask: null,
  /**
   * Conflict rings get their own group: which rings overlap depends on
   * the zoom, so they are redrawn on every zoom, not only on filter changes.
   */
  conflicts: null,
  /** Redraws the conflict rings for the current zoom, or null when they are off. */
  redrawConflicts: null,
};

/**
 * Reads a colour token from the stylesheet.
 *
 * Leaflet's canvas renderer cannot resolve `var(--name)`, so map marks
 * are given the resolved value instead.
 *
 * @param {string} name A custom property name, e.g. "--theft".
 * @returns {string} The colour it holds in the current theme.
 */
function cssColor(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * True when the page is showing its dark theme.
 *
 * @returns {boolean}
 */
function isDarkTheme() {
  const forced = document.documentElement.dataset.theme;
  if (forced) return forced === "dark";
  return matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Feet in a metre, for the margin in BASEMAP. */
const FEET_PER_METRE = 3.28084;

/** Zoom level the campus frame is measured at; any level would do. */
const FRAME_ZOOM = 16;

/**
 * Turns a projected point into screen orientation: the map's bearing,
 * applied clockwise.
 *
 * @param {L.Point} point A projected point.
 * @param {number} bearing Degrees clockwise.
 * @returns {L.Point}
 */
function toScreenAxes(point, bearing) {
  const angle = (bearing * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return L.point(point.x * cos - point.y * sin, point.x * sin + point.y * cos);
}

/**
 * The campus area: a rectangle square to the turned map, around a point on
 * each road that bounds campus (CAMPUS_FRAME), plus a margin.
 *
 * Measuring along the turned axes, rather than north and east, means the
 * rectangle lines up with the screen.
 *
 * @param {L.Map} map The map.
 * @returns {L.Bounds} The rectangle, in turned pixels at FRAME_ZOOM.
 */
function campusFrame(map) {
  const anchors = CAMPUS_FRAME.anchors.map((anchor) => anchor.latLng);
  const points = anchors.map((latLng) =>
    toScreenAxes(map.project(latLng, FRAME_ZOOM), BASEMAP.bearing)
  );

  const centerLat = d3.mean(anchors, (latLng) => latLng[0]);
  const metresPerPixel =
    (40075016.686 * Math.cos((centerLat * Math.PI) / 180)) / 2 ** (FRAME_ZOOM + 8);
  const pad = CAMPUS_FRAME.marginFt / FEET_PER_METRE / metresPerPixel;

  const bounds = L.bounds(points);
  return L.bounds(bounds.min.subtract([pad, pad]), bounds.max.add([pad, pad]));
}

/**
 * Widens or deepens the campus frame, about its centre, to the shape of
 * the map panel, so the whole frame fits and nothing past it is shaded.
 *
 * @param {L.Map} map The map.
 * @param {L.Bounds} frame The campus frame, in turned pixels at FRAME_ZOOM.
 * @returns {L.Bounds} The panel-shaped frame.
 */
function fitToPanel(map, frame) {
  const size = map.getSize();
  const extent = frame.getSize();
  const panelAspect = size.x / size.y;

  const half =
    extent.x / extent.y > panelAspect
      ? L.point(extent.x, extent.x / panelAspect).divideBy(2)
      : L.point(extent.y * panelAspect, extent.y).divideBy(2);

  const center = frame.getCenter();
  return L.bounds(center.subtract(half), center.add(half));
}

/**
 * A frame's corners on the ground.
 *
 * @param {L.Map} map The map.
 * @param {L.Bounds} frame A frame, in turned pixels at FRAME_ZOOM.
 * @returns {Array<L.LatLng>}
 */
function frameCorners(map, frame) {
  const { min, max } = frame;
  return [min, L.point(max.x, min.y), max, L.point(min.x, max.y)].map((point) =>
    map.unproject(toScreenAxes(point, -BASEMAP.bearing), FRAME_ZOOM)
  );
}

/**
 * The zoom at which a panel-shaped frame fills the map panel.
 *
 * @param {L.Map} map The map.
 * @param {L.Bounds} frame The frame, in turned pixels at FRAME_ZOOM.
 * @returns {number}
 */
function frameZoom(map, frame) {
  const scale = map.getSize().x / frame.getSize().x;
  const snap = map.options.zoomSnap;
  return Math.ceil((FRAME_ZOOM + Math.log2(scale)) / snap) * snap;
}

/**
 * Pans the map back so the panel shows nothing past the campus frame.
 *
 * Leaflet's own maxBounds works north-and-east, so it cannot hold a
 * turned rectangle; this does the same job along the turned axes.
 *
 * @param {L.Map} map The map.
 * @param {L.Bounds} frame The frame, in turned pixels at FRAME_ZOOM.
 */
function keepInsideFrame(map, frame) {
  const zoom = map.getZoom();
  const scale = 2 ** (zoom - FRAME_ZOOM);
  const half = map.getSize().divideBy(2);
  const center = toScreenAxes(map.project(map.getCenter(), zoom), BASEMAP.bearing);

  /** Clamps one axis, centring when the frame is narrower than the panel. */
  function clamp(value, low, high) {
    return low > high ? (low + high) / 2 : Math.min(Math.max(value, low), high);
  }

  const x = clamp(center.x, frame.min.x * scale + half.x, frame.max.x * scale - half.x);
  const y = clamp(center.y, frame.min.y * scale + half.y, frame.max.y * scale - half.y);
  if (Math.abs(x - center.x) < 0.5 && Math.abs(y - center.y) < 0.5) return;

  map.panTo(map.unproject(toScreenAxes(L.point(x, y), -BASEMAP.bearing), zoom));
}

/**
 * Builds the map in its host. Called once on startup.
 *
 * @param {HTMLElement} host Element to draw into; must be in the document
 *     and have a height.
 * @param {Object} data Output of loadData.
 * @param {Function} onLayersChange Called after a layer checkbox changes.
 */
function createCampusMap(host, data, onLayersChange) {
  const map = L.map(host, {
    zoomSnap: 0.25,
    rotate: true,
    bearing: BASEMAP.bearing,
    // The turn is fixed: no compass button, and no rotating by gesture.
    rotateControl: false,
    touchRotate: false,
    shiftKeyRotate: false,
    compassBearing: false,
  });

  // Opens showing the whole campus, out to the four roads around it, and
  // can't be zoomed out or panned past that. The frame is reshaped to the
  // panel whenever the panel changes size.
  const campus = campusFrame(map);
  let frame = fitToPanel(map, campus);
  map.setView(L.latLngBounds(frameCorners(map, frame)).getCenter(), frameZoom(map, frame));

  const fitFrame = () => {
    frame = fitToPanel(map, campus);
    const zoom = frameZoom(map, frame);
    map.setMinZoom(zoom);
    if (map.getZoom() < zoom) map.setZoom(zoom, { animate: false });
    keepInsideFrame(map, frame);
    drawOutsideMask(frameCorners(map, frame));
  };
  map.on("moveend", () => keepInsideFrame(map, frame));

  // One pane per layer, so theft bubbles never hide the conflict rings
  // drawn over them, whatever order they were switched on in. The data
  // panes sit in the pane that turns with the map; the label pane does
  // not, so building names stay level.
  const turned = map.getPane("rotatePane");
  map.createPane("mask", turned).style.zIndex = 390;
  map.createPane("routes", turned).style.zIndex = 410;
  map.createPane("thefts", turned).style.zIndex = 420;
  map.createPane("conflicts", turned).style.zIndex = 430;
  map.createPane("labels").style.zIndex = 440;

  CAMPUS_MAP.map = map;
  CAMPUS_MAP.overlays = L.layerGroup().addTo(map);
  CAMPUS_MAP.conflicts = L.layerGroup().addTo(map);
  map.on("zoomend", () => CAMPUS_MAP.redrawConflicts?.());
  CAMPUS_MAP.routeRenderer = L.canvas({ pane: "routes", tolerance: 4 });
  CAMPUS_MAP.labels = buildingLabels(data);
  map.on("zoomend moveend", placeBuildingLabels);

  CAMPUS_MAP.tiles = L.tileLayer(BASEMAP.tiles, {
    attribution: BASEMAP.attribution,
    maxZoom: BASEMAP.maxZoom,
  }).addTo(map);
  map.attributionControl.addAttribution(
    CREDITS.filter((credit) => !credit.url).map((credit) => credit.label).join(" · ")
  );
  fitFrame();

  // The stylesheet re-tints the tiles if the reader's theme changes while
  // the page is open; the marks take their colours from the theme, so
  // they are redrawn.
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", onLayersChange);

  CAMPUS_MAP.controls = layerControl(onLayersChange);
  CAMPUS_MAP.controls.addTo(map);

  CAMPUS_MAP.legend = L.control({ position: "bottomleft" });
  CAMPUS_MAP.legend.onAdd = () => {
    const node = el("div", "map-legend");
    L.DomEvent.disableClickPropagation(node);
    return node;
  };
  CAMPUS_MAP.legend.addTo(map);

  // The host can change size without a window resize (a box above it
  // growing, say), so watch the host itself.
  new ResizeObserver(() => {
    map.invalidateSize();
    fitFrame();
  }).observe(host);
}

/**
 * Shades everything outside the cropped area.
 *
 * Leaflet still loads a few tiles past the bounds while panning; dimming
 * them makes the edge of the data read as the edge of the map.
 *
 * @param {Array<L.LatLng>} corners The cropped area's corners.
 */
function drawOutsideMask(corners) {
  const world = [
    [-90, -180],
    [-90, 180],
    [90, 180],
    [90, -180],
  ];
  if (CAMPUS_MAP.mask) CAMPUS_MAP.mask.remove();
  CAMPUS_MAP.mask = L.polygon([world, corners], {
    pane: "mask",
    stroke: false,
    fillColor: cssColor("--bg"),
    fillOpacity: BASEMAP.maskOpacity,
    interactive: false,
  }).addTo(CAMPUS_MAP.map);
}

/**
 * Builds the checkbox panel that switches map layers.
 *
 * @param {Function} onChange Called after any change.
 * @returns {L.Control} The control, not yet added to a map.
 */
function layerControl(onChange) {
  const control = L.control({ position: "topright" });

  control.onAdd = () => {
    const node = el("div", "map-layers");
    node.append(el("div", "ml-title", "Map layers"));

    MAP_LAYERS.forEach((layer) => {
      const row = el("label", "ml-row");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = STATE.mapLayers[layer.key];
      box.onchange = () => {
        STATE.mapLayers[layer.key] = box.checked;
        onChange();
      };
      row.append(box, el("span", `ml-sw ml-sw-${layer.key}`), document.createTextNode(layer.label));
      node.append(row);
    });

    // Clicks and scrolls on the panel must not pan or zoom the map.
    L.DomEvent.disableClickPropagation(node);
    L.DomEvent.disableScrollPropagation(node);
    return node;
  };

  return control;
}

/**
 * Redraws the data layers for the current filters and layer switches.
 *
 * @param {Object} context Data, counts and the zone click handler.
 */
function updateCampusMap(context) {
  const { data, counts, incidentCounts, selectZone } = context;
  const overlays = CAMPUS_MAP.overlays;
  overlays.clearLayers();

  const legendItems = [];

  if (STATE.mapLayers.routes) {
    legendItems.push(...drawRouteLayer(overlays, data, counts.segmentRides));
  }
  if (STATE.mapLayers.thefts) {
    legendItems.push(...drawTheftLayer(overlays, data, incidentCounts, selectZone));
  }
  CAMPUS_MAP.conflicts.clearLayers();
  CAMPUS_MAP.redrawConflicts = null;
  if (STATE.mapLayers.conflicts) {
    const redraw = () => {
      CAMPUS_MAP.conflicts.clearLayers();
      return drawConflictLayer(CAMPUS_MAP.conflicts, data, counts.conflictRides);
    };
    CAMPUS_MAP.redrawConflicts = redraw;
    legendItems.push(...redraw());
  }

  // Building names are always shown.
  const { map, labels } = CAMPUS_MAP;
  if (!map.hasLayer(labels)) {
    labels.addTo(map);
    placeBuildingLabels();
  }

  const legendNode = CAMPUS_MAP.legend.getContainer();
  legendNode.innerHTML = "";
  legendNode.hidden = legendItems.length === 0;
  legendNode.append(legend(legendItems));
}

/**
 * Builds a text label for each landmark, library and residence hall.
 *
 * @param {Object} data Output of loadData.
 * @returns {L.LayerGroup} The labels, not yet on the map.
 */
function buildingLabels(data) {
  const group = L.layerGroup();

  data.landmarkFeatures.forEach((feature) => {
    const [lon, lat] = feature.geometry.coordinates;
    const { label, category, priority } = feature.properties;
    const marker = L.marker([lat, lon], {
      pane: "labels",
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: `bldg-label bldg-${category}`,
        html: `<span>${label}</span>`,
        iconSize: null,
      }),
    });
    marker.priority = priority;
    group.addLayer(marker);
  });

  return group;
}

/**
 * Shows the building labels that fit at the current zoom.
 *
 * Labels are placed in priority order and any that would overlap one
 * already placed is hidden, so zooming in reveals more names rather than
 * piling them on top of each other.
 */
function placeBuildingLabels() {
  const { map, labels } = CAMPUS_MAP;
  if (!map.hasLayer(labels)) return;

  const zoom = map.getZoom();
  const gap = MAP.labelGap;
  const placed = [];

  labels.getLayers().forEach((marker) => {
    const node = marker.getElement();
    if (!node) return;
    const span = node.firstChild;

    if (marker.priority > 1 && zoom < MAP.hallLabelMinZoom) {
      span.style.visibility = "hidden";
      return;
    }

    const box = span.getBoundingClientRect();
    const overlaps = placed.some(
      (other) =>
        box.left - gap < other.right &&
        box.right + gap > other.left &&
        box.top - gap < other.bottom &&
        box.bottom + gap > other.top
    );

    span.style.visibility = overlaps ? "hidden" : "visible";
    if (!overlaps) placed.push(box);
  });
}

/**
 * Wires the shared tooltip to a Leaflet layer.
 *
 * @param {L.Layer} layer The mark.
 * @param {Function} contentFor Returns the tooltip HTML.
 */
function tooltipOn(layer, contentFor) {
  layer.on("mouseover", (event) => showTip(event.originalEvent, contentFor()));
  layer.on("mousemove", (event) => moveTip(event.originalEvent));
  layer.on("mouseout", hideTip);
}

/**
 * Draws ridden segments, weighted by how many rides used them.
 *
 * Busiest segments are drawn last so they sit on top of quieter ones.
 *
 * @param {L.LayerGroup} group Where to draw.
 * @param {Object} data Output of loadData.
 * @param {Map<string, number>} segmentRides Filtered ride counts.
 * @returns {Array<Object>} Legend entries for this layer.
 */
function drawRouteLayer(group, data, segmentRides) {
  const ridden = data.segmentFeatures
    .filter((feature) => segmentRides.get(feature.properties.segment_id) > 0)
    .sort((a, b) =>
      d3.ascending(
        segmentRides.get(a.properties.segment_id),
        segmentRides.get(b.properties.segment_id)
      )
    );

  const maxRides = d3.max(ridden, (f) => segmentRides.get(f.properties.segment_id)) || 1;

  // Square root, because stroke width is read as the area of ink laid down
  // rather than as a length.
  const strokeWidth = d3
    .scaleSqrt()
    .domain([1, maxRides])
    .range([MAP.minSegmentStroke, MAP.maxSegmentStroke])
    .clamp(true);

  // On dark tiles the busiest routes must be the brightest, and on light
  // tiles the darkest, so the ramp runs the other way in each theme.
  const ramp = isDarkTheme() ? MAP.rideRampDark : MAP.rideRampLight;
  const rideColor = d3
    .scaleSequential(d3.interpolateRgb(ramp[0], ramp[1]))
    .domain([0, Math.sqrt(maxRides)]);

  const renderer = CAMPUS_MAP.routeRenderer;

  ridden.forEach((feature) => {
    const rides = segmentRides.get(feature.properties.segment_id);
    const line = L.polyline(
      feature.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
      {
        renderer,
        color: rideColor(Math.sqrt(rides)),
        weight: strokeWidth(rides),
        opacity: 0.95,
        lineCap: "round",
      }
    );
    tooltipOn(line, () => segmentTooltip(feature, rides));
    group.addLayer(line);
  });

  return [
    { label: "Fewer rides", color: ramp[0], shape: "line" },
    { label: `Busiest (${formatCount(maxRides)} rides)`, color: ramp[1], shape: "line" },
  ];
}

/**
 * Builds the tooltip for a segment.
 *
 * @param {Object} feature A segment feature.
 * @param {number} rides Rides on it under the current filters.
 * @returns {string} Tooltip HTML.
 */
function segmentTooltip(feature, rides) {
  const properties = feature.properties;
  const facility =
    FACILITIES.find((f) => f.key === properties.facility) || {
      label: properties.facility,
    };

  const road = properties.road_name
    ? `<div class="m">${properties.road_name}` +
      (properties.speed_limit_mph ? ` · ${properties.speed_limit_mph} mph` : "") +
      "</div>"
    : "";

  return (
    `<b>${routeLabel(properties)}</b>` +
    `<div class="m">${facility.label} · ${properties.length_ft} ft</div>` +
    road +
    `<div>${formatCount(rides)} ride${rides === 1 ? "" : "s"}</div>`
  );
}

/**
 * Draws rack zones as bubbles sized by reported thefts.
 *
 * Area encodes the count, so a zone with four times the thefts covers four
 * times the ink. Zones with no reports are drawn as small hollow marks:
 * they are part of the inventory, and leaving them out would imply the map
 * shows every rack.
 *
 * @param {L.LayerGroup} group Where to draw.
 * @param {Object} data Output of loadData.
 * @param {Map<string, number>} incidentCounts Filtered counts per zone.
 * @param {Function} onZoneClick Called with a zone_id.
 * @returns {Array<Object>} Legend entries for this layer.
 */
function drawTheftLayer(group, data, incidentCounts, onZoneClick) {
  const zones = data.zoneFeatures
    .map((feature) => ({
      feature,
      properties: feature.properties,
      count: incidentCounts.get(feature.properties.zone_id) || 0,
    }))
    .sort((a, b) => d3.descending(a.count, b.count));

  const maxCount = d3.max(zones, (z) => z.count) || 1;
  const radius = d3
    .scaleSqrt()
    .domain([0, maxCount])
    .range([0, MAP.maxTheftRadius * MAP.ringScale]);
  const theft = cssColor("--theft");

  zones.forEach((zone) => {
    const [lon, lat] = zone.feature.geometry.coordinates;
    const selected = zone.properties.zone_id === STATE.zoneId;

    const marker = L.circleMarker([lat, lon], {
      pane: "thefts",
      radius: zone.count ? radius(zone.count) : 2.5 * MAP.ringScale,
      color: selected ? cssColor("--ink") : zone.count ? theft : cssColor("--muted"),
      weight: selected ? 2.5 : 1,
      fillColor: theft,
      fillOpacity: zone.count ? (selected ? 0.8 : 0.5) : 0,
    });

    tooltipOn(marker, () => zoneTooltip(zone));
    if (zone.count) {
      marker.on("click", () => {
        hideTip();
        onZoneClick(zone.properties.zone_id);
      });
    }
    group.addLayer(marker);
  });

  return [{ label: "Reported thefts (click to filter)", color: theft, shape: "dot" }];
}

/**
 * One labelled row in a tooltip.
 *
 * @param {string} label Short label.
 * @param {string} value Value HTML.
 * @returns {string} Row HTML.
 */
function tipRow(label, value) {
  return `<div class="tip-row"><span>${label}</span><span>${value}</span></div>`;
}

/**
 * Builds the tooltip for a rack zone: where it is and how many thefts.
 *
 * @param {Object} zone A zone with its filtered count.
 * @returns {string} Tooltip HTML.
 */
function zoneTooltip(zone) {
  const { name, kind } = zone.properties;
  const incidents = filteredIncidents(DATA, { ...STATE, zoneId: zone.properties.zone_id });

  const attempted = incidents.filter((i) => i.report_type === "attempted_theft").length;
  const countNote = attempted ? ` <span class="m">(${attempted} attempted)</span>` : "";

  return (
    `<b>${name}</b>` +
    `<div class="m">${kind === "off_campus" ? "Off campus" : "On campus"}</div>` +
    `<div class="tip-big">${zone.count} reported theft${zone.count === 1 ? "" : "s"}${countNote}</div>`
  );
}

/**
 * Draws the places where rides meet a major road.
 *
 * These mark exposure to traffic, not crashes, so they are drawn as rings
 * rather than filled warning dots. A ring reads as "look here", where a
 * solid red blob would read as "something happened here".
 *
 * @param {L.LayerGroup} group Where to draw.
 * @param {Object} data Output of loadData.
 * @param {Map<number, number>} conflictRides Filtered counts.
 * @returns {Array<Object>} Legend entries for this layer.
 */
function drawConflictLayer(group, data, conflictRides) {
  const points = conflictPointsByRides(data, conflictRides);

  const maxCount = d3.max(points, (p) => p.count) || 1;
  const radius = d3
    .scaleSqrt()
    .domain([0, maxCount])
    .range([3, MAP.maxConflictRadius].map((r) => r * MAP.ringScale));
  const accent = cssColor("--accent");

  visibleConflictRings(points, radius, maxCount).forEach(({ point, latLng, r }) => {
    const marker = L.circleMarker(latLng, {
      pane: "conflicts",
      radius: r,
      color: accent,
      weight: 2,
      fill: true,
      // A transparent fill keeps the whole ring hoverable.
      fillOpacity: 0,
      // Unsignalized points get a solid ring, signalized ones a dashed one,
      // so the distinction survives in greyscale and for colour-blind readers.
      dashArray: point.properties.signalized ? "3 2" : null,
    });
    tooltipOn(marker, () => conflictTooltip(point));
    group.addLayer(marker);
  });

  return [
    { label: "Meets a major road, no signal", color: accent, shape: "ring" },
    { label: "Signalized", color: accent, shape: "ring-dashed" },
  ];
}

/**
 * Picks the conflict rings worth drawing at the current zoom.
 *
 * Quiet points (below MAP.minConflictShare of the busiest) are dropped.
 * Then, busiest first, a ring is kept only if it clears every ring
 * already kept, so a small ring never sits under a bigger one. Rings
 * keep their pixel size as the map zooms, so zooming in spreads them out
 * and lets hidden ones come back.
 *
 * @param {Array<Object>} points Output of conflictPointsByRides, busiest first.
 * @param {Function} radius Ride count to ring radius, in pixels.
 * @param {number} maxCount Rides at the busiest point.
 * @returns {Array<{point: Object, latLng: L.LatLng, r: number}>} Rings to draw.
 */
function visibleConflictRings(points, radius, maxCount) {
  const { map } = CAMPUS_MAP;
  const minCount = maxCount * MAP.minConflictShare;
  const kept = [];

  points
    .filter((point) => point.count >= minCount)
    .forEach((point) => {
      const [lon, lat] = point.feature.geometry.coordinates;
      const latLng = L.latLng(lat, lon);
      const xy = map.latLngToLayerPoint(latLng);
      const r = radius(point.count);
      const clear = kept.every(
        (ring) => xy.distanceTo(ring.xy) >= ring.r + r + MAP.conflictRingGap
      );
      if (clear) kept.push({ point, latLng, xy, r });
    });

  return kept;
}

/**
 * Conflict points that rides reach under the current filters, busiest
 * first.
 *
 * @param {Object} data Output of loadData.
 * @param {Map<number, number>} conflictRides Filtered counts.
 * @returns {Array<Object>} Points with their filtered ride count.
 */
function conflictPointsByRides(data, conflictRides) {
  return data.conflictFeatures
    .map((feature, index) => ({
      feature,
      properties: feature.properties,
      index,
      count: conflictRides.has(index) ? conflictRides.get(index) : feature.properties.rides,
    }))
    .filter((point) => point.count > 0)
    .sort((a, b) => d3.descending(a.count, b.count));
}

/**
 * Builds the tooltip for a conflict point: the roads and how riders are
 * protected where they cross.
 *
 * @param {Object} point A conflict point.
 * @returns {string} Tooltip HTML.
 */
function conflictTooltip(point) {
  const p = point.properties;
  const roads = p.major_roads.filter((road) => !/^(On|Off) Ramp/.test(road));

  const control = p.signalized
    ? "Traffic signal"
    : '<b class="warn">No signal</b>';
  const treatments = p.city_crossing_treatment.map((t) =>
    t.replace(/ Only$/, "").replace("Raised Refuge Island OR Curb Extension(s)", "Refuge island or curb extension")
  );
  if (p.osm_crossing.includes("marked") && !treatments.length) treatments.push("Marked crosswalk");
  if (p.osm_crossing.includes("unmarked")) treatments.push("Unmarked crossing");

  return (
    `<b>${(roads.length ? roads : p.major_roads).join(" / ")}</b>` +
    tipRow("Crossing", [control, ...treatments].join(" · "))
  );
}
