// Google returns at most 60 results per search, so one search can't cover the county.
// This splits the county into areas small enough that no search hits that limit.
// It uses free ID-only searches, and stores only the areas' coordinates.

const zipCenters = require("./zipCenters");
const regionToZips = require("./regionToZips");

const TEXT_QUERY = "mexican restaurant";
const COUNTY = { south: 32.53, west: -117.61, north: 33.51, east: -115.9 };
const RESULT_LIMIT = 60;
const MIN_TILE_DEGREES = 0.005; // about a third of a mile
const REGION_MARGIN = 0.02; // about a mile, because ZIP centers only approximate borders
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const zipToRegion = {};
for (const [region, zips] of Object.entries(regionToZips)) {
  for (const zip of zips) zipToRegion[zip] = region;
}

// The border climbs steadily from the Pacific to Arizona.
function borderLatitude(lng) {
  return 32.534 + ((lng + 117.124) * (32.718 - 32.534)) / (117.124 - 114.72);
}

function isInMexico(area) {
  return area.north <= borderLatitude(area.west);
}

function split({ south, west, north, east }) {
  const lat = (south + north) / 2;
  const lng = (west + east) / 2;
  return [
    { south, west, north: lat, east: lng },
    { south, west: lng, north: lat, east },
    { south: lat, west, north, east: lng },
    { south: lat, west: lng, north, east },
  ];
}

function nearestRegion(lat, lng) {
  let best;
  let bestDistance = Infinity;
  const lngScale = Math.cos((lat * Math.PI) / 180);
  for (const [zip, center] of Object.entries(zipCenters)) {
    const distance = Math.hypot(lat - center.lat, (lng - center.lng) * lngScale);
    if (distance < bestDistance) {
      best = zipToRegion[zip];
      bestDistance = distance;
    }
  }
  return best;
}

// Which regions an area may touch, so a region's page doesn't pay to search the whole county.
function regionsFor(area) {
  const south = area.south - REGION_MARGIN;
  const west = area.west - REGION_MARGIN;
  const height = area.north + REGION_MARGIN - south;
  const width = area.east + REGION_MARGIN - west;
  const rows = Math.ceil(height / REGION_MARGIN);
  const columns = Math.ceil(width / REGION_MARGIN);
  const regions = new Set();
  for (let i = 0; i <= rows; i++) {
    for (let j = 0; j <= columns; j++) {
      regions.add(nearestRegion(south + (height * i) / rows, west + (width * j) / columns));
    }
  }
  return [...regions];
}

// How much of an area is probably in the region, from 0 to 1.
function regionShare(area, region) {
  let inRegion = 0;
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      const lat = area.south + ((area.north - area.south) * (i + 0.5)) / 5;
      const lng = area.west + ((area.east - area.west) * (j + 0.5)) / 5;
      if (nearestRegion(lat, lng) === region) inRegion++;
    }
  }
  return inRegion / 25;
}

// The areas to search for a region, those most inside it first, so its first page is full.
function tilesForRegion(tiles, region) {
  if (region === "All") return tiles;
  return tiles
    .filter((tile) => tile.regions.includes(region))
    .map((tile) => ({ tile, share: regionShare(tile, region) }))
    .sort((a, b) => b.share - a.share)
    .map(({ tile }) => tile);
}

function distanceFromDowntown(area) {
  return Math.hypot((area.south + area.north) / 2 - 32.7157, (area.west + area.east) / 2 + 117.1611);
}

async function buildTiles(google) {
  const tiles = [];
  let pending = [COUNTY];
  while (pending.length) {
    const next = [];
    // A few at a time, to stay under Google's per-minute limit.
    for (let i = 0; i < pending.length; i += 5) {
      await Promise.all(
        pending.slice(i, i + 5).map(async (area) => {
          if (isInMexico(area)) return;
          const count = await google.countPlaces({ textQuery: TEXT_QUERY, area });
          if (count >= RESULT_LIMIT && area.north - area.south > MIN_TILE_DEGREES) {
            next.push(...split(area));
          } else if (count > 0) {
            tiles.push({ ...area, regions: regionsFor(area) });
          }
        })
      );
    }
    pending = next;
  }
  if (!tiles.length) throw new Error("Google found no restaurants in the county");
  return tiles.sort((a, b) => distanceFromDowntown(a) - distanceFromDowntown(b));
}

function createSearchTiles({ google, db, now = Date.now }) {
  const doc = db.collection("config").doc("searchTiles");
  let current = null;
  let building = null;

  function build() {
    if (!building) {
      building = buildTiles(google)
        .then(async (tiles) => {
          current = { tiles, createdAt: now() };
          await doc.set(current);
          return current;
        })
        .finally(() => {
          building = null;
        });
    }
    return building;
  }

  return {
    async get() {
      if (!current) {
        const saved = await doc.get();
        if (saved.exists) current = saved.data();
      }
      if (!current) return (await build()).tiles;
      if (now() - current.createdAt > MAX_AGE_MS) {
        build().catch((err) => console.error("Could not refresh search areas:", err.message));
      }
      return current.tiles;
    },
  };
}

module.exports = { createSearchTiles, buildTiles, tilesForRegion, zipToRegion, COUNTY, TEXT_QUERY };
