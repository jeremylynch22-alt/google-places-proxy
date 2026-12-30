const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const regionToZips = require("./regionToZips");
const { tilesForRegion, zipToRegion, COUNTY, TEXT_QUERY } = require("./searchTiles");

// A search can return few places in the chosen region, so one request keeps searching until it
// has enough. Each search is billed, so it stops after the maximum either way.
const ENOUGH_PLACES = 10;
const MAX_SEARCHES_PER_REQUEST = 3;

// Each reviewed place is a billed lookup, because Google does not allow keeping its details.
const REVIEWED_PER_REQUEST = 6;

function encodeCursor(cursor) {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCursor(text) {
  if (!text) return { tile: 0, pageToken: null };
  try {
    const { tile, pageToken } = JSON.parse(Buffer.from(text, "base64url").toString());
    if (Number.isInteger(tile) && tile >= 0 && (pageToken === null || typeof pageToken === "string")) {
      return { tile, pageToken };
    }
  } catch {}
  return null;
}

function zipOf(address) {
  return /\bCA (\d{5})\b/.exec(address || "")?.[1];
}

function isWanted(place, region) {
  if (place.businessStatus === "CLOSED_PERMANENTLY") return false;
  const zip = zipOf(place.formattedAddress);
  if (!zip) return false;
  if (region !== "All") return zipToRegion[zip] === region;
  return zip in zipToRegion || /^(919|920|921)/.test(zip);
}

function formatPlace(place, review) {
  const photo = place.photos?.[0];
  return {
    id: place.id,
    name: place.displayName?.text || "Unnamed restaurant",
    address: place.formattedAddress,
    rating: place.rating ?? null,
    location: place.location ? { lat: place.location.latitude, lng: place.location.longitude } : null,
    googleMapsUri: place.googleMapsUri || null,
    region: zipToRegion[zipOf(place.formattedAddress)] || null,
    photo: photo
      ? {
          name: photo.name,
          credits: (photo.authorAttributions || []).map(({ displayName, uri }) => ({ name: displayName, uri })),
        }
      : null,
    jerbertoRating: review?.jerbertoRating ?? null,
    videoUrl: review?.videoUrl ?? null,
  };
}

function parseReview(body) {
  const { jerbertoRating, videoUrl } = body || {};
  if (jerbertoRating !== null && !(typeof jerbertoRating === "number" && jerbertoRating >= 0 && jerbertoRating <= 5)) {
    return { error: "The rating must be a number from 0 to 5, or empty." };
  }
  if (videoUrl !== null) {
    if (typeof videoUrl !== "string" || !URL.canParse(videoUrl) || new URL(videoUrl).protocol !== "https:") {
      return { error: "The video must be a link that starts with https://, or empty." };
    }
  }
  return { review: { jerbertoRating, videoUrl } };
}

function sameToken(given, expected) {
  const hash = (text) => crypto.createHash("sha256").update(text).digest();
  return crypto.timingSafeEqual(hash(given), hash(expected));
}

function createApp({ google, tiles, reviews, mapsBrowserKey, adminToken }) {
  const app = express();
  app.use(express.json({ limit: "10kb" }));

  app.get("/", (req, res) => res.redirect("/demo.html"));
  app.use(express.static(path.join(__dirname, "public")));

  // Responses hold Google content, which must not be cached.
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  // One page of restaurants. Pass the returned nextCursor back to get the next page.
  app.get("/api/restaurants", async (req, res) => {
    const region = req.query.region || "All";
    const name = String(req.query.name || "").trim().slice(0, 100);
    let cursor = decodeCursor(req.query.cursor);
    if (region !== "All" && !Object.hasOwn(regionToZips, region)) {
      return res.status(400).json({ error: "Unknown region" });
    }
    if (!cursor) return res.status(400).json({ error: "Invalid cursor" });

    try {
      const areas = name
        ? [COUNTY]
        : tilesForRegion(await tiles.get(), region);
      const textQuery = name ? `${name} ${TEXT_QUERY}` : TEXT_QUERY;

      const found = [];
      for (let i = 0; i < MAX_SEARCHES_PER_REQUEST && cursor && found.length < ENOUGH_PLACES; i++) {
        const area = areas[cursor.tile];
        if (!area) {
          cursor = null;
          break;
        }
        const page = await google.searchPlaces({ textQuery, area, pageToken: cursor.pageToken });
        found.push(...page.places.filter((place) => isWanted(place, region)));
        if (page.nextPageToken) cursor = { tile: cursor.tile, pageToken: page.nextPageToken };
        else cursor = cursor.tile + 1 < areas.length ? { tile: cursor.tile + 1, pageToken: null } : null;
      }

      const byId = await reviews.forPlaces(found.map((place) => place.id));
      res.json({
        places: found.map((place) => formatPlace(place, byId[place.id])),
        nextCursor: cursor && encodeCursor(cursor),
      });
    } catch (err) {
      console.error("Restaurant search failed:", err);
      res.status(502).json({ error: "Restaurants could not be loaded. Please try again." });
    }
  });

  // The places Jerberto has reviewed, best first. Pass nextOffset back to get more.
  app.get("/api/reviewed", async (req, res) => {
    const offset = Number(req.query.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return res.status(400).json({ error: "Invalid offset" });
    try {
      const all = await reviews.list();
      const page = all.slice(offset, offset + REVIEWED_PER_REQUEST);
      const lookups = await Promise.allSettled(page.map(({ id }) => google.getPlace(id)));
      const failed = lookups.filter(({ status }) => status === "rejected");
      // One place Google no longer knows should not hide the others.
      for (const { reason } of failed) console.error("Reviewed place failed:", reason.message);
      if (page.length && failed.length === page.length) throw new Error("no reviewed place could be loaded");
      res.json({
        places: lookups.flatMap(({ value }, i) =>
          value && value.businessStatus !== "CLOSED_PERMANENTLY" ? [{ ...formatPlace(value, page[i]), id: page[i].id }] : []
        ),
        nextOffset: offset + page.length < all.length ? offset + page.length : null,
      });
    } catch (err) {
      console.error("Reviewed places failed:", err);
      res.status(502).json({ error: "Jerberto's menu could not be loaded. Please try again." });
    }
  });

  app.get("/api/photo", async (req, res) => {
    if (!google.isPhotoName(req.query.name)) return res.status(400).send("Invalid photo name");
    try {
      res.redirect(await google.photoUri(req.query.name));
    } catch (err) {
      console.error("Photo failed:", err.message);
      res.status(502).send("Photo unavailable");
    }
  });

  // The map key is visible to browsers by design. Never send GOOGLE_API_KEY here.
  app.get("/api/maps-key", (req, res) => {
    if (!mapsBrowserKey) return res.status(503).json({ error: "The map is not set up yet." });
    res.json({ key: mapsBrowserKey });
  });

  app.put("/api/reviews/:placeId", async (req, res) => {
    if (!adminToken) return res.status(503).json({ error: "Editing is not set up. Set ADMIN_TOKEN on the server." });
    const given = /^Bearer (.+)$/.exec(req.get("Authorization") || "")?.[1];
    if (!given || !sameToken(given, adminToken)) return res.status(401).json({ error: "Wrong password." });
    if (!/^[\w-]{10,300}$/.test(req.params.placeId)) return res.status(400).json({ error: "Invalid place ID." });

    const { review, error } = parseReview(req.body);
    if (error) return res.status(400).json({ error });
    try {
      await reviews.save(req.params.placeId, review);
      res.json(review);
    } catch (err) {
      console.error("Saving a review failed:", err);
      res.status(500).json({ error: "The review could not be saved. Please try again." });
    }
  });

  return app;
}

module.exports = { createApp };
