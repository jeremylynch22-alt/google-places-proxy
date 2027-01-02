const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const { AccountError, SESSION_LENGTH } = require("./accounts");
const regionToZips = require("./regionToZips");
const { cleanJpeg } = require("./jpeg");
const { createLimiter } = require("./limiter");
const { SITE, cityPage, homePage, pagePath, pagePaths, restaurantPage, sitemap } = require("./pages");
const { isRobot } = require("./visits");
const { savePicture } = require("./videos");
const { isShort, youtubeId } = require("./youtube");

const COUNTY = { south: 32.5, north: 33.6, west: -117.7, east: -116.0 };
const MAX_PHOTO_BYTES = 900_000; // a Firestore document holds up to 1 MiB

const MAX_VISITOR_PHOTO_BYTES = 600_000; // every restaurant could have one within Firestore's free 1 GiB
const MAX_VISITOR_PHOTO_SIDE = 1000; // pixels; the page makes photos this small before sending them

// The site's other addresses. Search engines should only see one.
const OTHER_HOSTS = new Set(["google-places-proxy-i3w5.onrender.com", "www.jerbertos.com"]);

const INFO_PAGES = ["/kitchen.html", "/merch.html", "/ratings.html", "/terms.html", "/privacy.html", "/money.html"];

const SESSION_COOKIE = "__Host-session"; // browsers only accept this name over HTTPS and from this exact site

class BadRequest extends Error {}

function text(value, label, { max, required = false }) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new BadRequest(`${label} must be text.`);
  value = value.trim();
  if (required && !value) throw new BadRequest(`${label} is missing.`);
  if (value.length > max) throw new BadRequest(`${label} can have up to ${max} characters.`);
  return value;
}

// Jerberto's score for one dish, in the same steps as a visitor's rating.
function dishScore(value = null, label) {
  const isScore = typeof value === "number" && value >= 0 && value <= 5 && Number(value.toFixed(1)) === value;
  if (value !== null && !isScore) throw new BadRequest(`${label} must be a number from 0 to 5, such as 4 or 4.5, or empty.`);
  return value;
}

function dollars(value = null, label) {
  const isPrice = typeof value === "number" && value > 0 && value <= 200 && Number(value.toFixed(2)) === value;
  if (value !== null && !isPrice) throw new BadRequest(`${label} must be an amount up to 200 dollars, such as 18.50, or empty.`);
  return value;
}

function parsePlace(body) {
  const { jerbertoRating = null, videoUrl = null, region, lat = null, lng = null, hidden = false } = body || {};
  const place = {
    name: text(body?.name, "The name", { max: 100, required: true }),
    address: text(body?.address, "The address", { max: 200 }),
    writtenReview: text(body?.writtenReview, "The written review", { max: 2000 }) || null,
    burritoScore: dishScore(body?.burritoScore, "The burrito score"),
    rolledTacoScore: dishScore(body?.rolledTacoScore, "The rolled taco score"),
    orderPrice: dollars(body?.orderPrice, "The price"),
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

// What Jerberto's phone page (/review) and spreadsheets can change.
const REVIEW_FIELDS = ["jerbertoRating", "burritoScore", "rolledTacoScore", "orderPrice", "writtenReview", "videoUrl"];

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

function emailAddress(value) {
  const email = text(value, "The email address", { max: 254, required: true });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequest("That email address doesn’t look right.");
  return email;
}

// Not trimmed: spaces are part of a password.
function newPassword(value) {
  if (typeof value !== "string" || value.length < 8) throw new BadRequest("The password needs at least 8 characters.");
  if (value.length > 128) throw new BadRequest("The password can have up to 128 characters.");
  return value;
}

function newUsername(value) {
  const username = text(value, "The username", { max: 20, required: true });
  if (!/^[A-Za-z0-9][\w-]{2,19}$/.test(username)) {
    throw new BadRequest("The username needs 3 to 20 letters, numbers, dashes or underscores, and starts with a letter or number.");
  }
  return username;
}

function documentId(value) {
  if (typeof value !== "string" || !/^[\w-]{1,300}$/.test(value) || /^__.*__$/.test(value)) throw new BadRequest("Invalid ID.");
  return value;
}

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function matchesHash(given, hash) {
  return crypto.timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(hash));
}

function sameToken(given, expected) {
  return matchesHash(given, sha256(expected));
}

// What browsers get. A photo's address changes when the photo does.
function publicPlace(place) {
  const { id, name, address, region, lat, lng, jerbertoRating, videoUrl, writtenReview, burritoScore = null, rolledTacoScore = null, orderPrice = null, visitorCount, visitorTenths, photo, photoFrom, hidden } = place;
  const page = pagePath(place);
  return {
    id, name, address, region, lat, lng, jerbertoRating, videoUrl,
    youtubeId: videoUrl && youtubeId(videoUrl),
    ...(videoUrl && isShort(videoUrl) && { upright: true }),
    ...(writtenReview && { writtenReview }),
    ...(burritoScore !== null && { burritoScore }),
    ...(rolledTacoScore !== null && { rolledTacoScore }),
    ...(orderPrice !== null && { orderPrice }),
    ...(visitorCount > 0 && { visitorRating: { average: Math.round((visitorTenths * 10) / visitorCount) / 100, count: visitorCount } }),
    photo: photo && `/api/photos/${encodeURIComponent(id)}?v=${photo}`,
    ...(photoFrom === "own" && { ownPhoto: true }),
    ...(photoFrom === "visitor" && { visitorPhoto: true }),
    ...(page && { page }),
    ...(hidden && { hidden }),
  };
}

// Without accounts, the site works but nobody can sign up or rate. Without videos, it doesn't follow YouTube.
function createApp({ guide, visits, accounts = null, videos = null, adminToken, summaryKeyHash = null, fetch }) {
  const app = express();
  const suggestionLimit = createLimiter({ perVisitor: 5, total: 60 });
  const passwordLimit = createLimiter({ perVisitor: 20, total: Infinity });
  const signUpLimit = createLimiter({ perVisitor: 5, total: 90 }); // Firebase allows 100 an hour
  const signInLimit = createLimiter({ perVisitor: 20, total: Infinity });
  const emailLimit = createLimiter({ perVisitor: 5, total: 30 }); // Firebase allows 150 password resets a day
  const ratingLimit = createLimiter({ perVisitor: 120, total: Infinity });
  const viewLimit = createLimiter({ perVisitor: 200, total: Infinity });
  // Render's proxy sets this header. It is only counted in memory, never saved.
  const visitor = (req) => req.get("cf-connecting-ip") || req.ip;

  // Express 4 does not catch errors from async handlers.
  const handle = (failure, handler) => async (req, res, next) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
      if (err instanceof AccountError) return res.status(err.status).json({ error: err.message });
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

  app.use((req, res, next) => {
    const isPage = ["GET", "HEAD"].includes(req.method) && !req.path.startsWith("/api/");
    if (isPage && OTHER_HOSTS.has(req.hostname)) return res.redirect(301, SITE + req.originalUrl);
    next();
  });
  // The page's address until December 2026.
  app.get("/demo.html", (req, res) => res.redirect(301, `/${/\?.*/.exec(req.originalUrl)?.[0] ?? ""}`));

  const publicPlaces = async () => (await guide.list()).map(publicPlace);
  const sendPage = (res, html) => res.set("Cache-Control", "no-cache").type("html").send(html);

  app.get("/", async (req, res) => {
    const places = await publicPlaces().catch((err) => {
      console.error("The home page has no restaurants:", err);
      return []; // the page itself tells visitors, and has a form that may still work
    });
    sendPage(res, homePage(places));
  });
  // Anyone can open this page, but it shows and saves nothing without the editing password.
  app.get("/review", (req, res) => res.set("Cache-Control", "no-cache").sendFile(path.join(__dirname, "pages/review.html")));
  app.get("/mexican-food/:city", handle("The page could not be loaded", async (req, res, next) => {
    const html = cityPage(await publicPlaces(), req.params.city);
    if (!html) return next();
    sendPage(res, html);
  }));
  app.get("/restaurants/:slug", handle("The page could not be loaded", async (req, res, next) => {
    const found = restaurantPage(await publicPlaces(), req.params.slug, { canRate: Boolean(accounts) });
    if (!found) return next();
    if (found.moved) return res.redirect(301, found.moved);
    sendPage(res, found.html);
  }));
  app.get("/robots.txt", (req, res) => res.type("text").send(`User-agent: *\nDisallow:\n\nSitemap: ${SITE}/sitemap.xml\n`));
  app.get("/sitemap.xml", handle("The sitemap could not be loaded", async (req, res) => {
    res.type("application/xml").send(sitemap(await publicPlaces()));
  }));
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

  // YouTube's notices about Jerberto's channel. First it asks whether we want them.
  app.get("/api/youtube", (req, res) => {
    const { "hub.mode": mode, "hub.topic": topic, "hub.challenge": challenge } = req.query;
    if (!videos || mode !== "subscribe" || topic !== videos.topic || typeof challenge !== "string") return res.status(404).end();
    res.set("X-Content-Type-Options", "nosniff").type("text").send(challenge);
  });
  app.post("/api/youtube", express.raw({ type: () => true, limit: "100kb" }), handle("The notice could not be handled", async (req, res) => {
    const isReal = videos && Buffer.isBuffer(req.body) && videos.isSigned(req.body, req.get("X-Hub-Signature"));
    if (isReal) await videos.read(req.body.toString());
    res.status(204).end(); // also for a false one, as the standard asks
  }));

  app.use(express.json({ limit: "10kb" }));

  app.get("/api/places", handle("The restaurants could not be loaded", async (req, res) => {
    res.set("Cache-Control", "no-cache"); // ask each time, but send it again only if it changed
    res.json({ places: await publicPlaces() });
  }));

  // Sent by public/count.js. The answer is always the same, because the page doesn't need one.
  app.post("/api/visits", handle("The visit could not be counted", async (req, res) => {
    const { path: page, from } = req.body || {};
    const isPerson = !isRobot(req.get("User-Agent")) && typeof from === "string" && !viewLimit.isFull(visitor(req));
    if (isPerson && (INFO_PAGES.includes(page) || pagePaths(await publicPlaces()).includes(page))) {
      viewLimit.add(visitor(req));
      visits.add(page, from === req.hostname ? null : from);
    }
    res.status(204).end();
  }));

  app.get("/api/visits", editorOnly, handle("The visitor numbers could not be loaded", async (req, res) => {
    res.json(await visits.report());
  }));

  // For the weekly summary, which has its own key instead of the editing password. Only totals belong here.
  app.get("/api/summary", handle("The summary could not be loaded", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (passwordLimit.isFull(visitor(req))) return res.status(429).json({ error: "Too many wrong keys. Try again in an hour." });
    const given = /^Bearer (.+)$/.exec(req.get("Authorization") || "")?.[1];
    if (!summaryKeyHash || !given || !matchesHash(given, summaryKeyHash)) {
      passwordLimit.add(visitor(req));
      return res.status(401).json({ error: "Wrong key." });
    }
    const [visitTotals, waiting, accountCount] = await Promise.all([visits.summary(), guide.waiting(), accounts?.count() ?? null]);
    res.json({ visits: visitTotals, waiting, accounts: accountCount });
  }));

  app.get("/api/photos/:id", handle("The photo could not be loaded", async (req, res) => {
    const jpeg = await guide.photo(documentId(req.params.id));
    if (!jpeg) return res.status(404).end();
    res.set("Cache-Control", "public, max-age=31536000, immutable").type("jpeg").send(jpeg);
  }));

  // Visitors' accounts and ratings. The cookie is only sent with requests from this site's own pages.

  const cookieOptions = { path: "/", secure: true, httpOnly: true, sameSite: "strict" };
  const tooMany = (res) => res.status(429).json({ error: "Too many tries. Please try again in an hour." });
  const signedInAs = async (session, res) => {
    const { uid, ...user } = await accounts.user(session);
    res.cookie(SESSION_COOKIE, session, { ...cookieOptions, maxAge: SESSION_LENGTH }).json({ user });
  };

  async function readUser(req) {
    const session = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(req.get("Cookie") || "")?.[1];
    return session ? accounts.user(session) : null;
  }

  // Handlers for people who are signed in, who they get as req.user.
  const forUser = (failure, handler) => handle(failure, async (req, res) => {
    req.user = await readUser(req);
    if (!req.user) return res.status(401).json({ error: "Please sign in first." });
    await handler(req, res);
  });

  app.get("/api/account", handle("Your account could not be loaded", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!accounts) return res.json({ available: false, user: null });
    const { uid, ...user } = (await readUser(req)) || {};
    res.json({ available: true, user: uid ? user : null });
  }));

  app.use(["/api/account", "/api/session", "/api/places/:id/rating"], (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (accounts) return next();
    res.status(503).json({ error: "Accounts are not open yet." });
  });

  app.post("/api/account", handle("Your account could not be created", async (req, res) => {
    const { username, email, password } = req.body || {};
    const details = { username: newUsername(username), email: emailAddress(email), password: newPassword(password) };
    if (signUpLimit.isFull(visitor(req))) return tooMany(res);
    signUpLimit.add(visitor(req));
    await signedInAs(await accounts.signUp(details), res);
  }));

  app.delete("/api/account", forUser("Your account could not be deleted", async (req, res) => {
    await accounts.remove(req.user);
    res.clearCookie(SESSION_COOKIE, cookieOptions).json({});
  }));

  app.post("/api/account/confirmation", forUser("The email could not be sent", async (req, res) => {
    if (emailLimit.isFull(visitor(req))) return tooMany(res);
    emailLimit.add(visitor(req));
    if (!req.user.confirmed) await accounts.resendConfirmation(req.user.uid);
    res.json({});
  }));

  app.post("/api/account/reset", handle("The email could not be sent", async (req, res) => {
    const email = emailAddress(req.body?.email);
    if (emailLimit.isFull(visitor(req))) return tooMany(res);
    emailLimit.add(visitor(req));
    await accounts.resetPassword(email);
    res.json({});
  }));

  app.post("/api/session", handle("You could not be signed in", async (req, res) => {
    const login = text(req.body?.login, "The username or email address", { max: 254, required: true });
    const { password } = req.body;
    if (typeof password !== "string" || !password || password.length > 128) throw new BadRequest("The password is missing or too long.");
    if (signInLimit.isFull(visitor(req))) return tooMany(res);
    const session = await accounts.signIn(login, password);
    if (!session) {
      signInLimit.add(visitor(req));
      return res.status(401).json({ error: "That username, email address or password isn’t right." });
    }
    await signedInAs(session, res);
  }));

  app.delete("/api/session", (req, res) => res.clearCookie(SESSION_COOKIE, cookieOptions).json({}));

  app.put("/api/places/:id/rating", forUser("Your rating could not be saved", async (req, res) => {
    const id = documentId(req.params.id);
    const rating = req.body?.rating;
    const isRating = typeof rating === "number" && rating >= 0 && rating <= 5 && Number(rating.toFixed(1)) === rating;
    if (rating !== null && !isRating) throw new BadRequest("The rating must be a number from 0 to 5, such as 4 or 4.5.");
    if (!req.user.confirmed) return res.status(403).json({ error: "Please confirm your email address first." });
    const place = await guide.get(id);
    if (!place || place.hidden) return res.status(404).json({ error: "That restaurant is not in the guide." });
    if (ratingLimit.isFull(req.user.uid)) return tooMany(res);
    ratingLimit.add(req.user.uid);
    await guide.rate(req.user.uid, id, rating);
    res.json({ visitorRating: publicPlace(await guide.get(id)).visitorRating || null });
  }));

  // Everything the editing page needs, including what visitors don't see.
  app.get("/api/editor", editorOnly, handle("The editing page could not be loaded", async (req, res) => {
    const [places, oldReviews, suggestions, waitingVideos] = await Promise.all([
      guide.list({ withHidden: true }), guide.unmatchedReviews(), guide.suggestions(), videos?.waiting() ?? [],
    ]);
    res.json({ places: places.map(publicPlace), oldReviews, suggestions, videos: waitingVideos });
  }));

  async function savePlace(id, req, res, old = {}) {
    const details = parsePlace({ videoUrl: old.videoUrl, ...req.body });
    const oldReview = req.body.oldReview && documentId(req.body.oldReview);
    const suggestion = req.body.suggestion && documentId(req.body.suggestion);
    const photo = suggestion && req.body.usePhoto === true ? await guide.suggestedPhoto(suggestion) : null;
    if (req.body.usePhoto === true && !photo) return res.status(409).json({ error: "That photo is no longer waiting. Reload the page." });
    res.json(publicPlace(await savePicture(guide, await guide.save(id, details, { oldReview, suggestion, photo }), fetch)));
  }

  app.post("/api/places", editorOnly, handle("The restaurant could not be saved", (req, res) =>
    savePlace(`own-${crypto.randomUUID()}`, req, res)));

  app.put("/api/places/:id", editorOnly, handle("The restaurant could not be saved", async (req, res) => {
    const id = documentId(req.params.id);
    const old = await guide.get(id);
    if (!old) return res.status(404).json({ error: "That restaurant is not in the guide." });
    await savePlace(id, req, res, old);
  }));

  // Changes only the parts of the review that were sent.
  app.put("/api/places/:id/review", editorOnly, handle("The review could not be saved", async (req, res) => {
    const id = documentId(req.params.id);
    const place = await guide.get(id);
    if (!place) return res.status(404).json({ error: "That restaurant is not in the guide." });
    const sent = REVIEW_FIELDS.filter((field) => Object.hasOwn(req.body || {}, field));
    if (!sent.length) throw new BadRequest("There is nothing to save.");
    const pick = (from) => Object.fromEntries(sent.map((field) => [field, from[field]]));
    const saved = await guide.save(id, pick(parsePlace({ ...place, ...pick(req.body) })));
    res.json(publicPlace(sent.includes("videoUrl") ? await savePicture(guide, saved, fetch) : saved));
  }));

  // Leaves everything else about the restaurant as it is, so showing it again brings it all back.
  app.put("/api/places/:id/hidden", editorOnly, handle("The change could not be saved", async (req, res) => {
    const id = documentId(req.params.id);
    const hidden = req.body?.hidden;
    if (typeof hidden !== "boolean") throw new BadRequest("Hidden must be true or false.");
    if (!(await guide.get(id))) return res.status(404).json({ error: "That restaurant is not in the guide." });
    res.json(publicPlace(await guide.save(id, { hidden })));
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
    res.json(publicPlace(await savePicture(guide, await guide.removePhoto(id), fetch)));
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

  // Videos from YouTube that wait until Jerberto says which restaurant they are about.
  app.put("/api/videos/:id", editorOnly, handle("The video could not be added", async (req, res) => {
    const placeId = documentId(req.body?.placeId);
    if (!(await guide.get(placeId))) return res.status(404).json({ error: "That restaurant is not in the guide." });
    const place = await videos?.choose(documentId(req.params.id), placeId);
    if (!place) return res.status(404).json({ error: "That video is no longer waiting. Reload the page." });
    res.json(publicPlace(place));
  }));

  app.delete("/api/videos/:id", editorOnly, handle("The video could not be removed", async (req, res) => {
    await videos?.dismiss(documentId(req.params.id));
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
