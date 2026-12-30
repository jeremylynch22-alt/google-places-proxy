const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createApp } = require("../app");
const { createReviews } = require("../reviews");
const { createSearchTiles } = require("../searchTiles");
const { fakeGoogle, fakeDb, place } = require("./fakes");

// 150 places around downtown, more than one Google search can return.
const downtown = Array.from({ length: 150 }, (_, i) =>
  place(`downtown-place-${i}`, 32.70 + (i % 15) * 0.002, -117.17 + Math.floor(i / 15) * 0.002, "92101")
);
const encinitas = place("encinitas-place", 33.045, -117.27, "92024");
const tijuana = place("tijuana-place", 32.545, -117.03, "x", { formattedAddress: "22000 Tijuana, B.C., Mexico" });
const closed = place("closed-place", 32.71, -117.16, "92101", { businessStatus: "CLOSED_PERMANENTLY" });

async function start(t, { places = [...downtown, encinitas, tijuana, closed], data, ...options } = {}) {
  const google = fakeGoogle(places);
  const db = fakeDb(data);
  const app = createApp({
    google: google.client,
    tiles: createSearchTiles({ google: google.client, db }),
    reviews: createReviews(db),
    ...options,
  });
  const server = app.listen(0);
  t.after(() => server.close());
  const get = (path, init) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { redirect: "manual", ...init });
  async function all(region) {
    const found = [];
    let cursor = "";
    do {
      const page = await (await get(`/api/restaurants?region=${encodeURIComponent(region)}&cursor=${cursor}`)).json();
      found.push(...page.places);
      cursor = page.nextCursor;
    } while (cursor);
    return found;
  }
  return { google, db, get, all };
}

test("finds every open restaurant in the county once, beyond Google's 60-result limit", async (t) => {
  const { all } = await start(t);
  const ids = (await all("All")).map((p) => p.id);
  assert.equal(ids.length, 151);
  assert.equal(new Set(ids).size, 151);
});

test("filters regions by the ZIP code in the address", async (t) => {
  const { all, google } = await start(t);
  assert.deepEqual((await all("North Coastal")).map((p) => p.id), ["encinitas-place"]);
  assert.ok(google.paidCalls() < 6, `used ${google.paidCalls()} paid searches`);
});

test("a region's first page starts inside the region, not in its neighbors", async (t) => {
  // Downtown is searched as several areas that touch South, and is nearer the center.
  const chulaVista = Array.from({ length: 70 }, (_, i) =>
    place(`south-place-${i}`, 32.6 + (i % 10) * 0.004, -117.07 + Math.floor(i / 10) * 0.004, "91910")
  );
  const { get } = await start(t, { places: [...downtown, ...chulaVista] });
  const page = await (await get("/api/restaurants?region=South")).json();
  assert.ok(page.places.length >= 10, `only ${page.places.length} places`);
});

test("shows reviews and videos, including videos saved by the old app", async (t) => {
  const { all } = await start(t, {
    data: {
      reviews: { "downtown-place-1": { jerbertoRating: 4.5, videoUrl: "https://v.example/new.mp4" }, "downtown-place-2": { jerbertoRating: 3 } },
      videos: {
        a: { place_id: "downtown-place-1", video_url: "https://v.example/old.mp4" },
        b: { place_id: "downtown-place-2", video_url: "https://v.example/two.mp4" },
      },
    },
  });
  const byId = Object.fromEntries((await all("Central")).map((p) => [p.id, p]));
  assert.equal(byId["downtown-place-1"].jerbertoRating, 4.5);
  assert.equal(byId["downtown-place-1"].videoUrl, "https://v.example/new.mp4");
  assert.equal(byId["downtown-place-2"].jerbertoRating, 3);
  assert.equal(byId["downtown-place-2"].videoUrl, "https://v.example/two.mp4");
  assert.equal(byId["downtown-place-3"].jerbertoRating, null);
});

test("lists reviewed places best first, a page at a time, with one lookup each", async (t) => {
  const reviews = Object.fromEntries(
    Array.from({ length: 11 }, (_, i) => [`downtown-place-${i}`, { jerbertoRating: i / 4, videoUrl: null }])
  );
  reviews["downtown-place-20"] = { jerbertoRating: null, videoUrl: null }; // cleared
  const { get, google } = await start(t, {
    data: { reviews, videos: { a: { place_id: "encinitas-place", video_url: "https://v.example/a.mp4" } } },
  });
  const first = await (await get("/api/reviewed")).json();
  assert.deepEqual(first.places.map((p) => p.id), [10, 9, 8, 7, 6, 5].map((i) => `downtown-place-${i}`));
  assert.equal(first.places[0].region, "Central");
  assert.equal(google.paidCalls(), 6);
  const second = await (await get(`/api/reviewed?offset=${first.nextOffset}`)).json();
  assert.deepEqual(second.places.map((p) => p.id), [4, 3, 2, 1, 0].map((i) => `downtown-place-${i}`).concat("encinitas-place"));
  assert.equal(second.places[5].videoUrl, "https://v.example/a.mp4");
  assert.equal(second.nextOffset, null);
  assert.equal((await get("/api/reviewed?offset=-1")).status, 400);
});

test("reviewed places that are gone or closed don't hide the others", async (t) => {
  const review = { jerbertoRating: 4, videoUrl: null };
  const { get, google } = await start(t, {
    data: { reviews: { "gone-place": review, "closed-place": review, "downtown-place-1": review } },
  });
  assert.deepEqual((await (await get("/api/reviewed")).json()).places.map((p) => p.id), ["downtown-place-1"]);
  google.fail = "quota exceeded";
  assert.equal((await get("/api/reviewed")).status, 502);
  const none = await start(t);
  assert.deepEqual(await (await none.get("/api/reviewed")).json(), { places: [], nextOffset: null });
  assert.equal(none.google.paidCalls(), 0);
});

test("stores no Google content", async (t) => {
  const { all, db } = await start(t);
  await all("All");
  assert.deepEqual(Object.keys(db.data), ["config"]);
  assert.doesNotMatch(JSON.stringify(db.data), /Taqueria|Main St|downtown-place/);
});

test("a rejected Google request is an error, is not saved, and recovers", async (t) => {
  const { get, google, db } = await start(t);
  google.fail = "API key not valid";
  const failed = await get("/api/restaurants");
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /key/i);
  assert.deepEqual(db.data, {});
  google.fail = null;
  assert.equal((await get("/api/restaurants")).status, 200);
});

test("searching by name uses one paid search", async (t) => {
  const { get, google } = await start(t);
  const page = await (await get("/api/restaurants?name=Taqueria")).json();
  assert.equal(page.places.length, 20);
  assert.equal(google.paidCalls(), 1);
  assert.match(google.calls.at(-1).textQuery, /^Taqueria /);
});

test("rejects bad input", async (t) => {
  const { get } = await start(t);
  assert.equal((await get("/api/restaurants?region=toString")).status, 400);
  assert.equal((await get("/api/restaurants?cursor=nonsense")).status, 400);
  assert.equal((await get("/api/photo?name=../../secret")).status, 400);
});

test("serves the page, photos and only the browser map key", async (t) => {
  const { get } = await start(t, { mapsBrowserKey: "browser-key" });
  assert.equal((await get("/")).headers.get("location"), "/demo.html");
  assert.equal((await get("/demo.html")).status, 200);
  assert.equal((await get("/api/photo?name=places/abc/photos/def")).headers.get("location"), "https://photos.example/1.jpg");
  assert.deepEqual(await (await get("/api/maps-key")).json(), { key: "browser-key" });
  const without = await start(t);
  assert.equal((await without.get("/api/maps-key")).status, 503);
});

test("saves reviews only with the right password and valid values", async (t) => {
  const { get, db } = await start(t, { adminToken: "secret" });
  const save = (token, body) =>
    get("/api/reviews/downtown-place-5", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const good = { jerbertoRating: 4.8, videoUrl: "https://youtu.be/abc" };
  assert.equal((await save("wrong", good)).status, 401);
  assert.equal((await save("secret", { ...good, jerbertoRating: 9 })).status, 400);
  assert.equal((await save("secret", { ...good, videoUrl: "javascript:alert(1)" })).status, 400);
  assert.equal(db.data.reviews, undefined);
  assert.equal((await save("secret", good)).status, 200);
  assert.deepEqual(db.data.reviews["downtown-place-5"], good);
  const closedForEditing = await start(t);
  assert.equal((await closedForEditing.get("/api/reviews/downtown-place-5", { method: "PUT" })).status, 503);
});
