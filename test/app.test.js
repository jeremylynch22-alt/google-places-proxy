const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createApp } = require("../app");
const { createGuide } = require("../guide");
const { createLimiter } = require("../limiter");
const { youtubeId } = require("../youtube");
const regionToZips = require("../regionToZips");
const restaurants = require("../data/restaurants.json");
const excluded = require("../data/excluded.json");
const { fakeDb } = require("./fakes");

const BASE = [
  { id: "a", name: "Alpha Tacos", address: "1 Main St, San Diego, CA 92101", region: "Central", lat: 32.71, lng: -117.16 },
  { id: "b", name: "Beta Burritos", address: "2 Main St, Encinitas, CA 92024", region: "North Coastal", lat: 33.04, lng: -117.29 },
];
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
const STILL = Buffer.from([0xff, 0xd8, 0xff, 9]);

async function start(t, { data, adminToken = "secret" } = {}) {
  const db = fakeDb(data);
  const stills = [];
  const fetchStill = async (url) => {
    stills.push(url);
    return url.includes("missing") ? new Response("", { status: 404 }) : new Response(STILL);
  };
  const server = createApp({ guide: createGuide({ db, restaurants: BASE }), adminToken, fetch: fetchStill }).listen(0);
  t.after(() => server.close());
  const call = (path, { method = "GET", body, token, headers = {} } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      redirect: "manual",
      headers: {
        ...(body && !Buffer.isBuffer(body) && { "Content-Type": "application/json" }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
    });
  const places = async () => (await (await call("/api/places")).json()).places;
  const save = (id, changes, token = "secret") =>
    call(`/api/places/${id}`, { method: "PUT", token, body: { ...BASE.find((place) => place.id === id), ...changes } });
  return { db, call, places, save, stills };
}

test("the restaurant list is complete, valid and holds nothing private", () => {
  assert.ok(restaurants.length > 1000);
  assert.equal(new Set(restaurants.map(({ id }) => id)).size, restaurants.length);
  for (const place of restaurants) {
    assert.deepEqual(Object.keys(place), ["id", "name", "address", "region", "lat", "lng"]);
    assert.ok(place.name && regionToZips[place.region].includes(place.address.slice(-5)), JSON.stringify(place));
    assert.match(place.id, /^[\w-]+$/);
    assert.doesNotMatch(place.name + place.address, /\(?\d{3}\)?[ -.]\d{3}[ -.]\d{4}/); // phone numbers
  }
});

test("places left off by hand stay off the list", () => {
  const listed = new Set(restaurants.map(({ id }) => id));
  assert.deepEqual(excluded.filter(({ id }) => listed.has(id)), []);
});

test("serves the page and the list", async (t) => {
  const { call, places } = await start(t);
  assert.equal((await call("/")).headers.get("location"), "/demo.html");
  assert.equal((await call("/demo.html")).status, 200);
  assert.deepEqual((await places())[0], { ...BASE[0], jerbertoRating: null, videoUrl: null, youtubeId: null, photo: null });
});

test("saved details win over the list, survive a restart, and hidden places are left out", async (t) => {
  const first = await start(t);
  assert.equal((await first.save("a", { name: " Alpha Tacos #1 ", jerbertoRating: 4.5 })).status, 200);
  assert.equal((await first.save("b", { hidden: true })).status, 200);
  const second = await start(t, { data: first.db.data });
  for (const { places } of [first, second]) {
    const shown = await places();
    assert.deepEqual(shown.map(({ name, jerbertoRating }) => [name, jerbertoRating]), [["Alpha Tacos #1", 4.5]]);
  }
  const editor = await (await second.call("/api/editor", { token: "secret" })).json();
  assert.equal(editor.places.find(({ id }) => id === "b").hidden, true);
});

test("adds a restaurant that is not on the list", async (t) => {
  const { call, places } = await start(t);
  const { id, ...details } = { ...BASE[0], name: "New Place", lat: null, lng: null };
  const added = await (await call("/api/places", { method: "POST", token: "secret", body: details })).json();
  assert.match(added.id, /^own-/);
  assert.deepEqual((await places()).map(({ name }) => name).sort(), ["Alpha Tacos", "Beta Burritos", "New Place"]);
});

test("only the right password can see or change anything private", async (t) => {
  const { call, save, db } = await start(t);
  const before = structuredClone(db.data);
  const requests = [
    ["/api/editor", {}],
    ["/api/places", { method: "POST", body: BASE[0] }],
    ["/api/places/a", { method: "PUT", body: BASE[0] }],
    ["/api/photos/a", { method: "PUT", body: JPEG, headers: { "Content-Type": "image/jpeg" } }],
    ["/api/suggestions/x", { method: "DELETE" }],
  ];
  for (const [path, options] of requests) {
    assert.equal((await call(path, options)).status, 401, path);
    assert.equal((await call(path, { ...options, token: "wrong" })).status, 401, path);
  }
  assert.deepEqual(db.data, before);
  for (let i = 0; i < 10; i++) await call("/api/editor", { token: "guess" });
  assert.equal((await save("a", {})).status, 429); // even the right one, so guessing learns nothing
  const closed = await start(t, { adminToken: "" });
  assert.equal((await closed.save("a", {})).status, 503);
});

test("rejects bad details", async (t) => {
  const { save, call, db } = await start(t);
  const bad = [
    { name: " " }, { name: "x".repeat(101) }, { name: 5 }, { region: "toString" }, { region: null }, { jerbertoRating: 9 },
    { jerbertoRating: "4" }, { videoUrl: "javascript:alert(1)" }, { lat: 0, lng: 0 }, { lat: null }, { hidden: "yes" }, { oldReview: "a/b" },
  ];
  for (const changes of bad) assert.equal((await save("a", changes)).status, 400, JSON.stringify(changes));
  assert.equal((await call("/api/places/nope", { method: "PUT", token: "secret", body: BASE[0] })).status, 404);
  assert.deepEqual(db.data, {});
});

test("shows a picture from the video until Jerberto adds a photo", async (t) => {
  const { save, call, places, db, stills } = await start(t);
  const picture = async () => {
    const { photo } = (await places()).find(({ id }) => id === "a");
    return photo && Buffer.from(await (await call(photo)).arrayBuffer());
  };
  await save("a", { videoUrl: "https://youtu.be/first-video" });
  assert.deepEqual(await picture(), STILL);
  await save("a", { videoUrl: "https://youtu.be/first-video", jerbertoRating: 4 });
  assert.equal(stills.length, 1);

  const upload = await call("/api/photos/a", { method: "PUT", token: "secret", body: JPEG, headers: { "Content-Type": "image/jpeg" } });
  assert.equal((await upload.json()).ownPhoto, true);
  await save("a", { videoUrl: "https://youtu.be/second-video" });
  assert.deepEqual(await picture(), JPEG);
  assert.equal(stills.length, 1);

  await save("b", { videoUrl: "https://youtu.be/third-video" });
  await save("b", { videoUrl: "https://youtu.be/missing-video" });
  assert.equal((await places()).find(({ id }) => id === "b").photo, null);
  assert.equal(db.data.photos.b, undefined);
  assert.equal((await call("/api/photos/b")).status, 404);
  const notJpeg = await call("/api/photos/a", { method: "PUT", token: "secret", body: Buffer.from("<svg>"), headers: { "Content-Type": "image/jpeg" } });
  assert.equal(notJpeg.status, 400);
});

test("lists ratings from the earlier site until each is matched, and never deletes them", async (t) => {
  const { call, save, db } = await start(t, {
    data: {
      reviews: {
        "google-1": { jerbertoRating: 3 },
        "google-2": { jerbertoRating: 4.9, videoUrl: null, name: "My favorite" },
        "google-3": { jerbertoRating: null, videoUrl: null },
      },
      videos: { x: { place_id: "google-1", video_url: "https://v.example/1.mp4" }, y: { place_id: "google-4", video_url: "https://v.example/4.mp4" } },
    },
  });
  const old = async () => (await (await call("/api/editor", { token: "secret" })).json()).oldReviews;
  assert.deepEqual(await old(), [
    { id: "google-2", name: "My favorite", jerbertoRating: 4.9, videoUrl: null },
    { id: "google-1", name: null, jerbertoRating: 3, videoUrl: "https://v.example/1.mp4" },
    { id: "google-4", name: null, jerbertoRating: null, videoUrl: "https://v.example/4.mp4" },
  ]);
  await save("a", { jerbertoRating: 3, videoUrl: "https://v.example/1.mp4", oldReview: "google-1" });
  await save("b", { videoUrl: "https://v.example/4.mp4", oldReview: "google-4" });
  assert.deepEqual((await old()).map(({ id }) => id), ["google-2"]);
  assert.deepEqual(db.data.reviews["google-1"], { jerbertoRating: 3, matchedTo: "a" });
  assert.equal(Object.keys(db.data.videos).length, 2);
});

test("suggestions wait for Jerberto, and adding or dismissing one removes it", async (t) => {
  const { call, places, db } = await start(t);
  const suggest = (body) => call("/api/suggestions", { method: "POST", body });
  assert.equal((await suggest({ name: "Tacos Nuevos", area: "Main St, Vista", note: "Try the birria", extra: "x" })).status, 201);
  assert.equal((await suggest({ name: "Second", area: "Poway" })).status, 201);
  assert.equal((await places()).length, 2);
  const { suggestions } = await (await call("/api/editor", { token: "secret" })).json();
  assert.deepEqual(Object.keys(suggestions[0]).sort(), ["area", "date", "id", "name", "note"]);

  const { id, ...details } = { ...BASE[0], name: "Tacos Nuevos", suggestion: suggestions[0].id };
  assert.equal((await call("/api/places", { method: "POST", token: "secret", body: details })).status, 200);
  assert.equal((await call(`/api/suggestions/${suggestions[1].id}`, { method: "DELETE", token: "secret" })).status, 200);
  assert.deepEqual(db.data.suggestions, {});
});

test("the suggestion form resists spam and bad input", async (t) => {
  const { call, db } = await start(t);
  const suggest = (body, visitor = "1.1.1.1") =>
    call("/api/suggestions", { method: "POST", body, headers: { "CF-Connecting-IP": visitor } });
  const good = { name: "Tacos", area: "Vista" };
  assert.equal((await suggest({ ...good, website: "https://spam.example" })).status, 201);
  assert.equal(db.data.suggestions, undefined);
  assert.equal((await suggest({ name: "Tacos" })).status, 400);
  assert.equal((await suggest({ ...good, note: "x".repeat(501) })).status, 400);
  assert.equal((await suggest({ ...good, note: "x".repeat(20_000) })).status, 413);
  assert.equal((await call("/api/suggestions", { method: "POST" })).status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await suggest(good)).status, 201);
  assert.equal((await suggest(good)).status, 429);
  assert.equal((await suggest(good, "2.2.2.2")).status, 201);
  assert.doesNotMatch(JSON.stringify(db.data), /1\.1\.1\.1/);
  for (let i = 0; i < 300; i++) db.data.suggestions[`old-${i}`] = good;
  assert.equal((await suggest(good, "3.3.3.3")).status, 503);
});

test("recovers after the database was away", async (t) => {
  const { call, db } = await start(t);
  db.fail = true;
  const failed = await call("/api/places");
  assert.equal(failed.status, 500);
  assert.doesNotMatch(await failed.text(), /Firestore/);
  db.fail = false;
  assert.equal((await call("/api/places")).status, 200);
});

test("limits start again each hour", () => {
  let time = 0;
  const limiter = createLimiter({ perVisitor: 1, total: 2, now: () => time });
  limiter.add("x");
  assert.deepEqual([limiter.isFull("x"), limiter.isFull("y")], [true, false]);
  limiter.add("y");
  assert.equal(limiter.isFull("z"), true);
  time = 3_600_000;
  assert.equal(limiter.isFull("x"), false);
});

test("recognizes YouTube links", () => {
  const links = ["https://youtu.be/abc_DEF-123?t=5", "https://www.youtube.com/watch?v=abc_DEF-123", "https://youtube.com/shorts/abc_DEF-123?x=1", "https://m.youtube.com/live/abc_DEF-123"];
  for (const link of links) assert.equal(youtubeId(link), "abc_DEF-123", link);
  for (const link of ["https://v.example/a.mp4", "https://youtube.com.evil.example/watch?v=abc_DEF-123", "https://youtu.be/../x"]) assert.equal(youtubeId(link), null, link);
});
