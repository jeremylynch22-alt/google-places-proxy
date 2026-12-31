const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const regionToZips = require("./regionToZips");
const { cleanJpeg } = require("./jpeg");
const { createLimiter } = require("./limiter");
const { isShort, videoStill, youtubeId } = require("./youtube");

const COUNTY = { south: 32.5, north: 33.6, west: -117.7, east: -116.0 };
const MAX_PHOTO_BYTES = 900_000; // a Firestore document holds up to 1 MiB

const MAX_VISITOR_PHOTO_BYTES = 600_000; // every restaurant could have one within Firestore's free 1 GiB
const MAX_VISITOR_PHOTO_SIDE = 1000; // pixels; the page makes photos this small before sending them

class BadRequest extends Error {}

function text(value, label, { max, required = false }) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new BadRequest(`${label} must be text.`);
  value = value.trim();
  if (required && !value) throw new BadRequest(`${label} is missing.`);
  if (value.length > max) throw new BadRequest(`${label} can have up to ${max} characters.`);
  return value;
}

function parsePlace(body) {
  const { jerbertoRating = null, videoUrl = null, region, lat = null, lng = null, hidden = false } = body || {};
  const place = {
    name: text(body?.name, "The name", { max: 100, required: true }),
    address: text(body?.address, "The address", { max: 200 }),
    writtenReview: text(body?.writtenReview, "The written review", { max: 2000 }) || null,
  };
  if (!Object.hasOwn(regionToZips, region)) throw new BadRequest("Choose a region.");
  if (jerbertoRating !== null && !(typeof jerbertoRating === "number" && jerbertoRating >= 0 && jerbertoRating <= 5)) {
    throw new BadRequest("The rating must be a number from 0 to 5, or empty.");
  }
  if (videoUrl !== null) {
    if (typeof videoUrl !== "string" || videoUrl.length > 500 || !URL.canParse(videoUrl) || new URL(videoUrl).protocol !== "https:") {
      throw new BadRequest("The video must be a link that starts with https://, or empty.");
    }
  }
  if (lat !== null || lng !== null) {
    const inCounty = typeof lat === "number" && typeof lng === "number"
      && lat >= COUNTY.south && lat <= COUNTY.north && lng >= COUNTY.west && lng <= COUNTY.east;
    if (!inCounty) throw new BadRequest("The map position must be in San Diego County, or empty.");
  }
  if (typeof hidden !== "boolean") throw new BadRequest("Hidden must be true or false.");
  return { ...place, region, lat, lng, jerbertoRating, videoUrl, hidden };
}

// The page sends a small JPEG, but anyone can send this server anything.
function visitorPhoto({ photo, photoRights }) {
  if (photo === undefined || photo === null) return null;
  if (photoRights !== true) throw new BadRequest("Please confirm that the photo is yours and that we may use it.");
  const file = typeof photo === "string" ? Buffer.from(photo, "base64") : Buffer.alloc(0);
  if (file.length > MAX_VISITOR_PHOTO_BYTES) throw new BadRequest("That photo is too large.");
  const jpeg = cleanJpeg(file, MAX_VISITOR_PHOTO_SIDE);
  if (!jpeg) throw new BadRequest("That photo can't be used. Please try another one.");
  return jpeg;
}

function documentId(value) {
  if (typeof value !== "string" || !/^[\w-]{1,300}$/.test(value) || /^__.*__$/.test(value)) throw new BadRequest("Invalid ID.");
  return value;
}

function sameToken(given, expected) {
  const hash = (value) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(hash(given), hash(expected));
}

// What browsers get. A photo's address changes when the photo does.
function publicPlace({ id, name, address, region, lat, lng, jerbertoRating, videoUrl, writtenReview, photo, photoFrom, hidden }) {
  return {
    id, name, address, region, lat, lng, jerbertoRating, videoUrl,
    youtubeId: videoUrl && youtubeId(videoUrl),
    ...(videoUrl && isShort(videoUrl) && { upright: true }),
    ...(writtenReview && { writtenReview }),
    photo: photo && `/api/photos/${encodeURIComponent(id)}?v=${photo}`,
    ...(photoFrom === "own" && { ownPhoto: true }),
    ...(photoFrom === "visitor" && { visitorPhoto: true }),
    ...(hidden && { hidden }),
  };
}

function createApp({ guide, adminToken, fetch }) {
  const app = express();
  const suggestionLimit = createLimiter({ perVisitor: 5, total: 60 });
  const passwordLimit = createLimiter({ perVisitor: 20, total: Infinity });
  // Render's proxy sets this header. It is only counted in memory, never saved.
  const visitor = (req) => req.get("cf-connecting-ip") || req.ip;

  // Express 4 does not catch errors from async handlers.
  const handle = (failure, handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
      console.error(`${failure}:`, err);
      res.status(500).json({ error: `${failure}. Please try again.` });
    }
  };

  function editorOnly(req, res, next) {
    if (!adminToken) return res.status(503).json({ error: "Editing is not set up. Set ADMIN_TOKEN on the server." });
    if (passwordLimit.isFull(visitor(req))) return res.status(429).json({ error: "Too many wrong passwords. Try again in an hour." });
    const given = /^Bearer (.+)$/.exec(req.get("Authorization") || "")?.[1];
    if (!given || !sameToken(given, adminToken)) {
      passwordLimit.add(visitor(req));
      return res.status(401).json({ error: "Wrong password." });
    }
    res.set("Cache-Control", "no-store");
    next();
  }

  app.get("/", (req, res) => res.redirect("/demo.html"));
  app.use(express.static(path.join(__dirname, "public")));

  // Before the smaller limit below, because a suggestion can hold a photo.
  const tooManySuggestions = (res) => res.status(429).json({ error: "That's a lot of suggestions. Please try again in an hour." });
  const roomForSuggestion = (req, res, next) => (suggestionLimit.isFull(visitor(req)) ? tooManySuggestions(res) : next());
  app.post("/api/suggestions", roomForSuggestion, express.json({ limit: "900kb" }), handle("Your suggestion could not be sent", async (req, res) => {
    const body = req.body || {};
    if (body.website) return res.status(201).json({}); // people can't see this field, so a program filled it in
    const listed = body.placeId ? await guide.get(documentId(body.placeId)) : null;
    if (body.placeId && (!listed || listed.hidden)) throw new BadRequest("That restaurant is not in the guide.");
    const suggestion = {
      name: listed?.name ?? text(body.name, "The restaurant's name", { max: 100, required: true }),
      area: listed?.address ?? text(body.area, "The address or area", { max: 200, required: true }),
      note: text(body.note, "The note", { max: 500 }),
      ...(listed && { placeId: listed.id }),
    };
    const jpeg = visitorPhoto(body);
    if (listed && !jpeg) throw new BadRequest("That restaurant is already on the list. You can add a photo of it.");
    if (suggestionLimit.isFull(visitor(req))) return tooManySuggestions(res); // others may have arrived meanwhile
    suggestionLimit.add(visitor(req));
    if (!(await guide.suggest(suggestion, jpeg))) {
      return res.status(503).json({ error: `Jerberto has a full plate of ${jpeg ? "photos" : "suggestions"}. Please try again later.` });
    }
    res.status(201).json({});
  }));

  app.use(express.json({ limit: "10kb" }));

  app.get("/api/places", handle("The restaurants could not be loaded", async (req, res) => {
    res.set("Cache-Control", "no-cache"); // ask each time, but send it again only if it changed
    res.json({ places: (await guide.list()).map(publicPlace) });
  }));

  app.get("/api/photos/:id", handle("The photo could not be loaded", async (req, res) => {
    const jpeg = await guide.photo(documentId(req.params.id));
    if (!jpeg) return res.status(404).end();
    res.set("Cache-Control", "public, max-age=31536000, immutable").type("jpeg").send(jpeg);
  }));

  // Everything the editing page needs, including what visitors don't see.
  app.get("/api/editor", editorOnly, handle("The editing page could not be loaded", async (req, res) => {
    const [places, oldReviews, suggestions] = await Promise.all([
      guide.list({ withHidden: true }), guide.unmatchedReviews(), guide.suggestions(),
    ]);
    res.json({ places: places.map(publicPlace), oldReviews, suggestions });
  }));

  // Without a photo from Jerberto or a visitor, show a picture from the video.
  async function withStill(place) {
    const video = place.videoUrl && youtubeId(place.videoUrl);
    if (["own", "visitor", video].includes(place.photoFrom)) return place;
    const still = video && (await videoStill(place.videoUrl, fetch));
    if (still) return guide.savePhoto(place.id, still, video);
    return place.photo ? guide.removePhoto(place.id) : place;
  }

  async function savePlace(id, req, res) {
    const details = parsePlace(req.body);
    const oldReview = req.body.oldReview && documentId(req.body.oldReview);
    const suggestion = req.body.suggestion && documentId(req.body.suggestion);
    const photo = suggestion && req.body.usePhoto === true ? await guide.suggestedPhoto(suggestion) : null;
    if (req.body.usePhoto === true && !photo) return res.status(409).json({ error: "That photo is no longer waiting. Reload the page." });
    res.json(publicPlace(await withStill(await guide.save(id, details, { oldReview, suggestion, photo }))));
  }

  app.post("/api/places", editorOnly, handle("The restaurant could not be saved", (req, res) =>
    savePlace(`own-${crypto.randomUUID()}`, req, res)));

  app.put("/api/places/:id", editorOnly, handle("The restaurant could not be saved", async (req, res) => {
    const id = documentId(req.params.id);
    if (!(await guide.get(id))) return res.status(404).json({ error: "That restaurant is not in the guide." });
    await savePlace(id, req, res);
  }));

  app.put("/api/photos/:id", editorOnly, express.raw({ type: "image/jpeg", limit: MAX_PHOTO_BYTES }), handle("The photo could not be saved", async (req, res) => {
    const id = documentId(req.params.id);
    const isJpeg = Buffer.isBuffer(req.body) && req.body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (!isJpeg) throw new BadRequest("The photo must be a JPEG picture.");
    if (!(await guide.get(id))) return res.status(404).json({ error: "That restaurant is not in the guide." });
    res.json(publicPlace(await guide.savePhoto(id, req.body, "own")));
  }));

  app.delete("/api/photos/:id", editorOnly, handle("The photo could not be removed", async (req, res) => {
    const id = documentId(req.params.id);
    if (!(await guide.get(id))) return res.status(404).json({ error: "That restaurant is not in the guide." });
    res.json(publicPlace(await withStill(await guide.removePhoto(id))));
  }));

  // A photo waiting for Jerberto's approval.
  app.get("/api/suggestions/:id/photo", editorOnly, handle("The photo could not be loaded", async (req, res) => {
    const photo = await guide.suggestedPhoto(documentId(req.params.id));
    if (!photo) return res.status(404).json({ error: "That photo is no longer waiting." });
    res.type("jpeg").send(photo.jpeg);
  }));

  app.delete("/api/suggestions/:id", editorOnly, handle("The suggestion could not be removed", async (req, res) => {
    await guide.dismissSuggestion(documentId(req.params.id));
    res.json({});
  }));

  // Bodies that are too large or not JSON.
  app.use("/api", (err, req, res, next) => {
    if (!err.status || err.status >= 500) return next(err);
    res.status(err.status).json({ error: err.status === 413 ? "That is too large to save." : "The request could not be read." });
  });

  return app;
}

module.exports = { createApp };
