const form = document.querySelector("#circuitForm");
const locationInput = document.querySelector("#locationInput");
const radiusInput = document.querySelector("#radiusInput");
const statusText = document.querySelector("#statusText");
const trackLength = document.querySelector("#trackLength");
const cornerCount = document.querySelector("#cornerCount");
const radiusReadout = document.querySelector("#radiusReadout");
const layoutStyle = document.querySelector("#layoutStyle");

if ("scrollRestoration" in history) {
  history.scrollRestoration = "manual";
}

const map = L.map("map", {
  zoomControl: false
}).setView([30.2672, -97.7431], 14);

L.control.zoom({ position: "topright" }).addTo(map);

L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).addTo(map);

const circuitLayer = L.layerGroup().addTo(map);

const sectorColors = ["#ff2f2f", "#f0c35a", "#30d5c8"];
const layoutNames = ["Street-routed", "Technical", "High-speed", "Stop-start", "Downtown"];

function hashString(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return Math.abs(hash >>> 0);
}

function seededRandom(seed) {
  let value = seed || 1;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function destinationPoint(lat, lng, distanceKm, bearingDeg) {
  const radiusEarth = 6371;
  const bearing = bearingDeg * Math.PI / 180;
  const lat1 = lat * Math.PI / 180;
  const lng1 = lng * Math.PI / 180;
  const angularDistance = distanceKm / radiusEarth;

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
    Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing)
  );

  const lng2 = lng1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
    Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2)
  );

  return [lat2 * 180 / Math.PI, lng2 * 180 / Math.PI];
}

function haversineKm(a, b) {
  const radiusEarth = 6371;
  const dLat = (b[0] - a[0]) * Math.PI / 180;
  const dLng = (b[1] - a[1]) * Math.PI / 180;
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return radiusEarth * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function smoothClosedPath(points) {
  const smoothed = [];
  for (let i = 0; i < points.length; i += 1) {
    const current = points[i];
    const next = points[(i + 1) % points.length];
    const q = [
      current[0] * 0.75 + next[0] * 0.25,
      current[1] * 0.75 + next[1] * 0.25
    ];
    const r = [
      current[0] * 0.25 + next[0] * 0.75,
      current[1] * 0.25 + next[1] * 0.75
    ];
    smoothed.push(q, r);
  }
  smoothed.push(smoothed[0]);
  return smoothed;
}

function buildControlPoints(center, radiusKm, seedText) {
  const seed = hashString(`${seedText}-${radiusKm}`);
  const random = seededRandom(seed);
  const pointCount = 7 + Math.floor(random() * 4);
  const rotation = random() * 360;
  const rawPoints = [];

  for (let i = 0; i < pointCount; i += 1) {
    const angle = rotation + (360 / pointCount) * i;
    const rhythm = i % 4 === 0 ? 0.48 : i % 3 === 0 ? 0.88 : 0.68;
    const wobble = 0.86 + random() * 0.34;
    const distance = Math.max(0.25, radiusKm * rhythm * wobble);
    rawPoints.push(destinationPoint(center.lat, center.lng, distance, angle));
  }

  return {
    points: rawPoints,
    seed
  };
}

function buildFallbackCircuit(center, radiusKm, seedText) {
  const controls = buildControlPoints(center, radiusKm, seedText);
  const path = smoothClosedPath(controls.points);
  const length = path.reduce((sum, point, index) => {
    if (index === 0) return sum;
    return sum + haversineKm(path[index - 1], point);
  }, 0);

  return {
    path,
    corners: controls.points,
    length,
    seed: controls.seed,
    routed: false
  };
}

function calculatePathLength(path) {
  return path.reduce((sum, point, index) => {
    if (index === 0) return sum;
    return sum + haversineKm(path[index - 1], point);
  }, 0);
}

function closeLoop(path) {
  if (path.length < 2) return path;
  const first = path[0];
  const last = path[path.length - 1];

  if (haversineKm(first, last) < 0.03) {
    return [...path.slice(0, -1), first];
  }

  return [...path, first];
}

function segmentLength(path, startIndex, endIndex) {
  let length = 0;
  for (let i = startIndex + 1; i <= endIndex; i += 1) {
    length += haversineKm(path[i - 1], path[i]);
  }
  return length;
}

function removeReturningSpurs(path) {
  let cleaned = closeLoop(path);
  const snapDistanceKm = 0.045;
  const minSpurLengthKm = 0.08;
  const maxSpurLengthKm = Math.max(0.45, calculatePathLength(cleaned) * 0.18);
  let changed = true;

  while (changed) {
    changed = false;

    for (let i = 0; i < cleaned.length - 8; i += 1) {
      for (let j = i + 6; j < cleaned.length - 1; j += 1) {
        const returnsToSameJunction = haversineKm(cleaned[i], cleaned[j]) < snapDistanceKm;
        if (!returnsToSameJunction) continue;

        const excursionLength = segmentLength(cleaned, i, j);
        const isShortDanglingExcursion =
          excursionLength > minSpurLengthKm &&
          excursionLength < maxSpurLengthKm;

        if (isShortDanglingExcursion) {
          cleaned = [
            ...cleaned.slice(0, i + 1),
            ...cleaned.slice(j + 1)
          ];
          cleaned = closeLoop(cleaned);
          changed = true;
          break;
        }
      }

      if (changed) break;
    }
  }

  return cleaned;
}

function bearingBetween(a, b) {
  const lat1 = a[0] * Math.PI / 180;
  const lat2 = b[0] * Math.PI / 180;
  const dLng = (b[1] - a[1]) * Math.PI / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function angleDelta(a, b) {
  return Math.abs(((b - a + 540) % 360) - 180);
}

function pointAtDistance(path, targetKm) {
  let covered = 0;

  for (let i = 1; i < path.length; i += 1) {
    const segmentLength = haversineKm(path[i - 1], path[i]);
    if (covered + segmentLength >= targetKm) {
      const ratio = segmentLength === 0 ? 0 : (targetKm - covered) / segmentLength;
      return [
        path[i - 1][0] + (path[i][0] - path[i - 1][0]) * ratio,
        path[i - 1][1] + (path[i][1] - path[i - 1][1]) * ratio
      ];
    }
    covered += segmentLength;
  }

  return path[path.length - 1];
}

function pathSegmentByDistance(path, startKm, endKm) {
  const segment = [];
  let covered = 0;

  for (let i = 1; i < path.length; i += 1) {
    const start = path[i - 1];
    const end = path[i];
    const partLength = haversineKm(start, end);
    const nextCovered = covered + partLength;

    if (nextCovered >= startKm && covered <= endKm) {
      if (!segment.length) {
        segment.push(pointAtDistance(path, startKm));
      }
      segment.push(end);
    }

    if (nextCovered >= endKm) {
      segment[segment.length - 1] = pointAtDistance(path, endKm);
      break;
    }

    covered = nextCovered;
  }

  return segment.length > 1 ? segment : path;
}

function pointAtDistanceBetween(path, startIndex, endIndex, targetKm) {
  let covered = 0;

  for (let i = startIndex + 1; i <= endIndex; i += 1) {
    const partLength = haversineKm(path[i - 1], path[i]);
    if (covered + partLength >= targetKm) {
      const ratio = partLength === 0 ? 0 : (targetKm - covered) / partLength;
      return [
        path[i - 1][0] + (path[i][0] - path[i - 1][0]) * ratio,
        path[i - 1][1] + (path[i][1] - path[i - 1][1]) * ratio
      ];
    }
    covered += partLength;
  }

  return path[endIndex];
}

function minDistanceToPath(point, path) {
  return path.reduce((minimum, pathPoint) => {
    return Math.min(minimum, haversineKm(point, pathPoint));
  }, Infinity);
}

function minDistanceToPoints(point, points) {
  if (!points.length) return Infinity;
  return points.reduce((minimum, otherPoint) => {
    return Math.min(minimum, haversineKm(point, otherPoint));
  }, Infinity);
}

function labelPointBesideCircuit(center, anchor, path, avoidPoints = [], options = {}) {
  const centerPoint = [center.lat, center.lng];
  const outwardBearing = bearingBetween(centerPoint, anchor);
  const labelIndex = options.labelIndex || 0;
  const minTrackClearance = options.minTrackClearance || 0.13;
  const minLabelClearance = options.minLabelClearance || 0.34;
  const baseDistances = options.distances || [0.2, 0.28, 0.36, 0.46];
  const bearings = [
    outwardBearing,
    outwardBearing + 45,
    outwardBearing - 45,
    outwardBearing + 90,
    outwardBearing - 90,
    outwardBearing + 135,
    outwardBearing - 135,
    outwardBearing + 180
  ];

  return bearings
    .flatMap((bearing, bearingIndex) => {
      return baseDistances.map((distance) => {
        const point = destinationPoint(anchor[0], anchor[1], distance + labelIndex * 0.01, bearing);
        const trackClearance = minDistanceToPath(point, path);
        const labelClearance = minDistanceToPoints(point, avoidPoints);
        const outwardPreference = bearingIndex === 0 ? 0.08 : bearingIndex < 3 ? 0.04 : 0;
        const readableTrackClearance = Math.min(trackClearance, 0.22);
        const readableLabelClearance = Math.min(labelClearance, 0.3);
        const trackPenalty = Math.max(0, minTrackClearance - trackClearance) * 2.8;
        const labelPenalty = Math.max(0, minLabelClearance - labelClearance) * 2.4;

        return {
          point,
          score:
            readableTrackClearance +
            readableLabelClearance * 0.65 +
            outwardPreference -
            distance * 0.12 -
            trackPenalty -
            labelPenalty
        };
      });
    })
    .sort((a, b) => b.score - a.score)[0].point;
}

function labelCandidatePoints(center, anchor, labelIndex = 0, distances = [0.18, 0.24, 0.32, 0.42]) {
  const centerPoint = [center.lat, center.lng];
  const outwardBearing = bearingBetween(centerPoint, anchor);
  const bearings = [
    outwardBearing,
    outwardBearing + 45,
    outwardBearing - 45,
    outwardBearing + 90,
    outwardBearing - 90,
    outwardBearing + 135,
    outwardBearing - 135,
    outwardBearing + 180
  ];

  return bearings.flatMap((bearing) => {
    return distances.map((distance) => {
      return destinationPoint(anchor[0], anchor[1], distance + labelIndex * 0.01, bearing);
    });
  });
}

function boxesOverlap(a, b) {
  return a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y;
}

function minPixelDistanceToCircuit(point, path) {
  const pixelPoint = map.latLngToContainerPoint(point);
  return path.reduce((minimum, pathPoint) => {
    const pathPixel = map.latLngToContainerPoint(pathPoint);
    return Math.min(minimum, pixelPoint.distanceTo(pathPixel));
  }, Infinity);
}

function chooseScreenLabelPoint(entry, placedBoxes, path) {
  const candidates = labelCandidatePoints(
    entry.center,
    entry.anchor,
    entry.labelIndex,
    entry.distances
  );
  const anchorPixel = map.latLngToContainerPoint(entry.anchor);

  return candidates
    .map((point) => {
      const pixel = map.latLngToContainerPoint(point);
      const box = {
        x: pixel.x - entry.size[0] / 2,
        y: pixel.y - entry.size[1] / 2,
        width: entry.size[0],
        height: entry.size[1]
      };
      const overlapPenalty = placedBoxes.reduce((penalty, placedBox) => {
        return penalty + (boxesOverlap(box, placedBox) ? 1000 : 0);
      }, 0);
      const circuitClearance = minPixelDistanceToCircuit(point, path);
      const circuitPenalty = Math.max(0, entry.minPixelTrackClearance - circuitClearance) * 18;
      const distancePenalty = pixel.distanceTo(anchorPixel) * 0.08;

      return {
        point,
        box,
        score: circuitClearance - circuitPenalty - overlapPenalty - distancePenalty
      };
    })
    .sort((a, b) => b.score - a.score)[0];
}

function adjustLabelLayout(labelEntries, path) {
  const placedBoxes = [];

  labelEntries.forEach((entry) => {
    const best = chooseScreenLabelPoint(entry, placedBoxes, path);
    if (!best) return;

    entry.marker.setLatLng(best.point);
    entry.leaders.forEach((leader) => {
      leader.setLatLngs([entry.anchor, best.point]);
    });
    placedBoxes.push(best.box);
  });
}

function detectStreetCornerData(path, maxCorners = 20) {
  const candidates = [];
  let distanceSoFar = 0;
  let lastCornerDistance = -Infinity;

  for (let i = 2; i < path.length - 2; i += 1) {
    distanceSoFar += haversineKm(path[i - 1], path[i]);
    const approach = bearingBetween(path[i - 2], path[i]);
    const exit = bearingBetween(path[i], path[i + 2]);
    const change = angleDelta(approach, exit);

    if (change > 30 && distanceSoFar - lastCornerDistance > 0.12) {
      candidates.push({
        point: path[i],
        change,
        distance: distanceSoFar,
        index: i
      });
      lastCornerDistance = distanceSoFar;
    }
  }

  return candidates
    .sort((a, b) => b.change - a.change)
    .slice(0, maxCorners)
    .sort((a, b) => a.index - b.index);
}

function straightnessScore(path, startIndex, endIndex) {
  const roadLength = segmentLength(path, startIndex, endIndex);
  if (roadLength <= 0) return null;

  const directLength = haversineKm(path[startIndex], path[endIndex]);
  const directness = directLength / roadLength;
  let maxTurn = 0;
  let totalTurn = 0;
  let samples = 0;

  for (let i = startIndex + 2; i <= endIndex - 2; i += 1) {
    const approach = bearingBetween(path[i - 2], path[i]);
    const exit = bearingBetween(path[i], path[i + 2]);
    const turn = angleDelta(approach, exit);
    maxTurn = Math.max(maxTurn, turn);
    totalTurn += turn;
    samples += 1;
  }

  const averageTurn = samples ? totalTurn / samples : 0;
  const isStraight =
    roadLength >= 0.25 &&
    directness >= 0.78 &&
    maxTurn <= 48 &&
    averageTurn <= 18;

  return {
    roadLength,
    directness,
    maxTurn,
    averageTurn,
    isStraight,
    score: roadLength * directness - averageTurn * 0.01 - maxTurn * 0.004
  };
}

function findDrsZone(path, cornerData) {
  if (path.length < 6) {
    return {
      point: path[Math.floor(path.length / 2)],
      reason: "short-route"
    };
  }

  const sortedCorners = cornerData
    .filter((corner) => corner.index > 0 && corner.index < path.length - 1)
    .sort((a, b) => a.index - b.index);

  const boundaries = [
    { index: 0 },
    ...sortedCorners,
    { index: path.length - 1 }
  ];

  const candidates = [];

  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const startIndex = boundaries[i].index;
    const endIndex = boundaries[i + 1].index;
    if (endIndex - startIndex < 4) continue;

    const straightness = straightnessScore(path, startIndex, endIndex);
    if (straightness?.isStraight) {
      candidates.push({
        startIndex,
        endIndex,
        ...straightness
      });
    }
  }

  if (!candidates.length) {
    const windowSize = Math.max(8, Math.floor(path.length * 0.08));

    for (let startIndex = 0; startIndex < path.length - windowSize; startIndex += Math.max(3, Math.floor(windowSize / 2))) {
      const endIndex = startIndex + windowSize;
      const straightness = straightnessScore(path, startIndex, endIndex);
      if (straightness?.isStraight) {
        candidates.push({
          startIndex,
          endIndex,
          ...straightness
        });
      }
    }
  }

  const best = candidates.sort((a, b) => b.score - a.score)[0];
  if (!best) {
    return {
      point: pointAtDistance(path, calculatePathLength(path) * 0.45),
      reason: "fallback"
    };
  }

  return {
    ...best,
    point: pointAtDistanceBetween(path, best.startIndex, best.endIndex, best.roadLength * 0.5),
    reason: "straight"
  };
}

async function routeAlongStreets(controlPoints) {
  const closedControls = [...controlPoints, controlPoints[0]];
  const coordinates = closedControls
    .map(([lat, lng]) => `${lng.toFixed(6)},${lat.toFixed(6)}`)
    .join(";");
  const url = new URL(`https://router.project-osrm.org/route/v1/driving/${coordinates}`);
  url.searchParams.set("overview", "full");
  url.searchParams.set("geometries", "geojson");
  url.searchParams.set("continue_straight", "false");
  url.searchParams.set("steps", "false");

  const response = await fetch(url.toString());
  if (!response.ok) {
    throw new Error("Street routing service is unavailable.");
  }

  const data = await response.json();
  const route = data.routes?.[0];
  const coordinatesOut = route?.geometry?.coordinates;

  if (!coordinatesOut?.length) {
    throw new Error("No street route could be found for that radius.");
  }

  return removeReturningSpurs(coordinatesOut.map(([lng, lat]) => [lat, lng]));
}

async function buildCircuit(center, radiusKm, seedText) {
  const controls = buildControlPoints(center, radiusKm, seedText);

  try {
    const path = await routeAlongStreets(controls.points);
    const cornerData = detectStreetCornerData(path);
    const drsZone = findDrsZone(path, cornerData);
    return {
      path,
      corners: cornerData.length ? cornerData.map((corner) => corner.point) : controls.points,
      cornerData,
      drsPoint: drsZone.point,
      drsZone,
      length: calculatePathLength(path),
      seed: controls.seed,
      routed: true
    };
  } catch (error) {
    const fallback = buildFallbackCircuit(center, radiusKm, seedText);
    fallback.routingError = error.message;
    return fallback;
  }
}

function iconFor(html, className, size) {
  return L.divIcon({
    html,
    className,
    iconSize: size,
    iconAnchor: [size[0] / 2, size[1] / 2]
  });
}

async function drawCircuit(center, radiusKm, locationName) {
  circuitLayer.clearLayers();
  map.invalidateSize();
  const circuit = await buildCircuit(center, radiusKm, locationName);
  window.latestCircuit = circuit;
  const path = circuit.path;
  const sectorLength = circuit.length / 3;
  const labelPoints = [];
  const labelEntries = [];

  L.circle([center.lat, center.lng], {
    radius: radiusKm * 1000,
    color: "#ffffff",
    opacity: 0.32,
    fillColor: "#30d5c8",
    fillOpacity: 0.055,
    weight: 1,
    dashArray: "7 9"
  }).addTo(circuitLayer);

  L.polyline(path, {
    color: "#1b1b1b",
    weight: 20,
    opacity: 0.9,
    lineCap: "round",
    lineJoin: "round"
  }).addTo(circuitLayer);

  for (let i = 0; i < 3; i += 1) {
    const startKm = i * sectorLength;
    const endKm = i === 2 ? circuit.length : (i + 1) * sectorLength;
    const sectorPath = pathSegmentByDistance(path, startKm, endKm);

    L.polyline(sectorPath, {
      color: sectorColors[i],
      weight: 10,
      opacity: 0.98,
      lineCap: "round",
      lineJoin: "round"
    }).addTo(circuitLayer);
  }

  L.polyline(path, {
    color: "#ffffff",
    weight: 2,
    opacity: 0.9,
    dashArray: "10 10"
  }).addTo(circuitLayer);

  const pitEndIndex = Math.max(4, Math.floor(path.length * 0.08));
  L.polyline(path.slice(0, pitEndIndex), {
    color: "#111111",
    weight: 8,
    opacity: 0.9,
    lineCap: "round",
    lineJoin: "round"
  }).addTo(circuitLayer);

  L.polyline(path.slice(0, pitEndIndex), {
    color: "#ffffff",
    weight: 4,
    opacity: 1,
    dashArray: "7 7",
    lineCap: "round",
    lineJoin: "round"
  }).addTo(circuitLayer);

  L.marker(path[0], {
    icon: iconFor("S/F", "start-label", [34, 34])
  }).addTo(circuitLayer);

  circuit.corners.forEach((corner, index) => {
    L.marker(corner, {
      icon: iconFor(String(index + 1), "corner-label", [26, 26])
    }).addTo(circuitLayer);
  });

  const drsAnchor = circuit.drsPoint || path[Math.floor(path.length * 0.42)];
  const drsLabelPoint = labelPointBesideCircuit(center, drsAnchor, path, labelPoints, {
    labelIndex: 3,
    minTrackClearance: 0.11,
    minLabelClearance: 0.34,
    distances: [0.2, 0.28, 0.36, 0.44]
  });
  labelPoints.push(drsLabelPoint);

  const drsLeaderShadow = L.polyline([drsAnchor, drsLabelPoint], {
    color: "#111111",
    weight: 4,
    opacity: 0.62,
    dashArray: "4 6",
    lineCap: "round"
  }).addTo(circuitLayer);

  const drsLeaderLine = L.polyline([drsAnchor, drsLabelPoint], {
    color: "#ffffff",
    weight: 2,
    opacity: 0.85,
    dashArray: "4 6",
    lineCap: "round"
  }).addTo(circuitLayer);

  const drsMarker = L.marker(drsLabelPoint, {
    icon: iconFor("DRS", "track-label", [48, 24])
  }).addTo(circuitLayer);
  labelEntries.push({
    anchor: drsAnchor,
    center,
    distances: [0.14, 0.2, 0.28, 0.36],
    labelIndex: 3,
    leaders: [drsLeaderShadow, drsLeaderLine],
    marker: drsMarker,
    minPixelTrackClearance: 26,
    size: [48, 24]
  });

  map.fitBounds(L.latLngBounds([...path, ...labelPoints]), {
    padding: [45, 45],
    maxZoom: 16
  });
  setTimeout(() => {
    map.invalidateSize();
    adjustLabelLayout(labelEntries, path);
  }, 160);

  trackLength.textContent = `${circuit.length.toFixed(2)} km`;
  cornerCount.textContent = circuit.corners.length;
  radiusReadout.textContent = `${radiusKm.toFixed(1)} km`;
  layoutStyle.textContent = circuit.routed ? layoutNames[circuit.seed % layoutNames.length] : "Fallback";
  return circuit;
}

async function geocodeLocation(query) {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");

  const response = await fetch(url.toString(), {
    headers: {
      "Accept": "application/json"
    }
  });

  if (!response.ok) {
    throw new Error("Geocoding service is unavailable right now.");
  }

  const results = await response.json();
  if (!results.length) {
    throw new Error("That location was not found. Try a city, landmark, or full address.");
  }

  return {
    lat: Number(results[0].lat),
    lng: Number(results[0].lon),
    label: results[0].display_name
  };
}

async function handleGenerate(event) {
  event.preventDefault();
  const location = locationInput.value.trim();
  const radiusKm = Number(radiusInput.value);

  if (!location || Number.isNaN(radiusKm)) return;

  statusText.textContent = "Locating streets and drafting a circuit layout...";
  form.querySelector("button").disabled = true;

  try {
    const center = await geocodeLocation(location);
    const circuit = await drawCircuit(center, radiusKm, location);
    const place = center.label.split(",").slice(0, 3).join(", ");
    statusText.textContent = circuit.routed
      ? `Street-routed circuit generated over ${place}.`
      : `Generated fallback layout over ${place}; ${circuit.routingError}`;
  } catch (error) {
    statusText.textContent = error.message;
  } finally {
    form.querySelector("button").disabled = false;
  }
}

form.addEventListener("submit", handleGenerate);

window.addEventListener("load", () => {
  const params = new URLSearchParams(window.location.search);
  const locationParam = params.get("location");
  const radiusParam = params.get("radius");

  if (locationParam) {
    locationInput.value = locationParam;
  }

  if (radiusParam) {
    radiusInput.value = radiusParam;
  }

  window.scrollTo(0, 0);
  setTimeout(() => map.invalidateSize(), 120);
  form.requestSubmit();
});

window.addEventListener("resize", () => {
  map.invalidateSize();
});
