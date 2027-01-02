const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { test } = require("node:test");
const { createAccounts } = require("../accounts");
const { createApp } = require("../app");
const { createGuide } = require("../guide");
const { directionsUrl, mobileKind } = require("../public/directions");
const { distance, milesText } = require("../public/distance");
const { cleanJpeg } = require("../jpeg");
const { createLimiter } = require("../limiter");
const { createVideos } = require("../videos");
const { matchVideo, videoCaption, videoTitle } = require("../public/video-match");
const { checkReviews, describeChanges, fillTemplate, unzip } = require("../public/spreadsheet");
const { createVisits } = require("../visits");
const { isShort, youtubeId } = require("../youtube");
const regionToZips = require("../regionToZips");
const restaurants = require("../data/restaurants.json");
const excluded = require("../data/excluded.json");
const included = require("../data/included.json");
const { fakeAuth, fakeDb } = require("./fakes");

const BASE = [
  { id: "a", name: "Alpha Tacos", address: "1 Main St, San Diego, CA 92101", region: "Central", lat: 32.71, lng: -117.16 },
  { id: "b", name: "Beta Burritos", address: "2 Main St, Encinitas, CA 92024", region: "North Coastal", lat: 33.04, lng: -117.29 },
];
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
const STILL = Buffer.from([0xff, 0xd8, 0xff, 9]);


// A complete JPEG file, though of nothing in particular.
const segment = (marker, content) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([head, Buffer.from(content)]);
};
function visitorJpeg({ width = 800, extra = [], end = [0xff, 0xd9] } = {}) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), ...extra, segment(0xdb, [1, 2]),
    segment(0xc0, [8, 2, 88, width >> 8, width & 255, 1, 1, 0x11, 0]), segment(0xc4, [3]),
    segment(0xda, [1, 1, 0, 0, 63, 0]), Buffer.from([5, 0xff, 0, 6, 0xff, 0xd0, 7]), Buffer.from(end),
  ]);
}

async function start(t, { data, adminToken = "secret", withAccounts = true, now, summaryKeyHash } = {}) {
  const db = fakeDb(data);
  const stills = [];
  const fetchStill = async (url) => {
    stills.push(url);
    return url.includes("missing") ? new Response("", { status: 404 }) : new Response(STILL);
  };
  const firebase = fakeAuth();
  const guide = createGuide({ db, restaurants: BASE });
  const visits = createVisits({ db, now });
  const accounts = withAccounts ? createAccounts({ ...firebase, db, guide, apiKey: "web-key" }) : null;
  const videos = createVideos({ db, guide, channel: "our-channel", key: "secret", fetch: fetchStill });
  const server = createApp({ guide, visits, accounts, videos, adminToken, summaryKeyHash, fetch: fetchStill }).listen(0);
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
  // A visitor's browser, which keeps its cookie.
  const browser = () => {
    let cookie = "";
    return async (path, method, body) => {
      const response = await call(path, { method, body, headers: { Cookie: `other=1; ${cookie}`, "CF-Connecting-IP": crypto.randomUUID() } });
      const set = response.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0];
      return { status: response.status, set, ...(await response.json()) };
    };
  };
  return { db, videos, visits, call, places, save, stills, firebase, browser };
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

test("restaurant names have one capitalization style", () => {
  const small = /^(de|del|y|e|a|and|of|at|by|on|to|el|la|los|las)$/;
  for (const { name } of restaurants) {
    const words = name.match(/[\p{L}\d]+(?:['’][\p{L}\d]+)*/gu);
    assert.doesNotMatch(words[0], /^\p{Ll}/u, name);
    assert.deepEqual(words.filter((word) => /^\p{Ll}/u.test(word) && !small.test(word)), [], name);
    assert.deepEqual(words.filter((word) => /^\p{Lu}{5,}$/u.test(word)), [], name);
    assert.doesNotMatch(name, / (De|Y|And) (?!Los Altos)/, name);
  }
});

test("places left off by hand stay off the list", () => {
  const listed = new Set(restaurants.map(({ id }) => id));
  assert.deepEqual(excluded.filter(({ id }) => listed.has(id)), []);
});

test("places added by hand and ones with a late permit renewal are listed", () => {
  const names = new Set(restaurants.map(({ name }) => name));
  assert.deepEqual(included.filter(({ id, name }) => !restaurants.some((place) => place.id === id) && !names.has(name)
    && !["Agave Grill and Cafe", "Picante Mexican Grill"].includes(name)), []); // listed under Overture's names
  assert.ok(names.has("JV's Mexican Food"));
});

test("serves the page and the list", async (t) => {
  const { call, places } = await start(t);
  assert.equal((await call("/")).status, 200);
  assert.equal((await call("/demo.html?edit=1")).headers.get("location"), "/?edit=1");
  assert.deepEqual((await places())[0], { ...BASE[0], jerbertoRating: null, videoUrl: null, youtubeId: null, photo: null });
});

const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(([, json]) => JSON.parse(json));

test("search engines get the rated restaurants, their pages and the cities in the HTML", async (t) => {
  const { call, places, save } = await start(t);
  const read = async (path) => (await call(path)).text();
  assert.match(await read("/"), /<section id="reviewedSection" hidden>/);
  assert.equal((await places())[0].page, undefined); // no page before there is a review
  assert.equal((await call("/mexican-food/san-diego")).status, 404); // too few places

  await save("a", { name: "Al's </script><b>Tacos", jerbertoRating: 4.5, writtenReview: "Great $& <salsa>" });
  const { page } = (await places())[0];
  assert.match(page, /^\/restaurants\/als-script-b-tacos-san-diego-[0-9a-f]{8}$/);
  const home = await read("/");
  assert.ok(home.includes(`href="${page}"`) && home.includes('href="/mexican-food/san-diego"'));
  assert.doesNotMatch(home, /<!-- (head|reviewed|cities) -->|<b>Tacos|hidden>\s*<h2>Jerberto/);

  const html = await read(page);
  assert.ok(html.includes("Great $&#38; &#60;salsa&#62;"));
  assert.ok(html.includes(`<link rel="canonical" href="https://jerbertos.com${page}" />`));
  assert.ok(html.includes("Beta Burritos")); // nearby
  const restaurant = jsonLd(html).find((data) => data["@type"] === "Restaurant");
  assert.equal(restaurant.address.streetAddress, "1 Main St");
  assert.equal(restaurant.aggregateRating, undefined); // Google wants visitors' ratings there, not Jerberto's

  const city = await read("/mexican-food/san-diego");
  assert.ok(city.includes(`href="${page}"`) && !city.includes("Beta Burritos"));
  const sitemap = await read("/sitemap.xml");
  assert.deepEqual([...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(([, url]) => url),
    ["/", "/mexican-food/san-diego", page].map((path) => `https://jerbertos.com${path}`));

  await save("a", { name: "Al's Tacos", jerbertoRating: 4.5 });
  assert.equal((await call(page)).headers.get("location"), (await places())[0].page);
  await save("a", { jerbertoRating: 4.5, hidden: true });
  assert.equal((await call(page)).status, 404);
});

test("the site's other addresses lead to jerbertos.com, except for the API", async (t) => {
  const { call } = await start(t);
  // fetch can't set Host.
  const get = (path) => new Promise((resolve, reject) => {
    call("/robots.txt").then(({ url }) =>
      http.get(new URL(path, url), { headers: { Host: "google-places-proxy-i3w5.onrender.com" } }, (res) => resolve(res.resume())).on("error", reject));
  });
  assert.equal((await get("/demo.html?edit=1")).headers.location, "https://jerbertos.com/demo.html?edit=1");
  assert.equal((await get("/api/places")).statusCode, 200);
});

test("the home page opens even when the restaurants can't be loaded", async (t) => {
  const { call, db } = await start(t);
  db.fail = true;
  t.mock.method(console, "error", () => {});
  const response = await call("/");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /id="suggestForm"/);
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

test("hiding a place takes it off every public page, and showing it brings everything back", async (t) => {
  const { call, places, save } = await start(t);
  await save("a", { jerbertoRating: 4.5, writtenReview: "Great salsa", videoUrl: "https://youtu.be/abcdefghijk" });
  const before = await places();
  const { page } = before[0];
  const hide = (id, hidden) => call(`/api/places/${id}/hidden`, { method: "PUT", token: "secret", body: { hidden } });

  assert.equal((await (await hide("a", true)).json()).hidden, true);
  assert.deepEqual((await places()).map(({ id }) => id), ["b"]);
  assert.equal((await call(page)).status, 404);
  for (const path of ["/", "/sitemap.xml"]) assert.ok(!(await (await call(path)).text()).includes(page), path);

  assert.equal((await hide("a", false)).status, 200);
  assert.deepEqual(await places(), before);
  assert.equal((await call(page)).status, 200);

  assert.equal((await hide("b", true)).status, 200); // one Jerberto has never edited
  assert.deepEqual((await places()).map(({ id }) => id), ["a"]);
  assert.equal((await hide("a", "yes")).status, 400);
  assert.equal((await hide("nowhere", true)).status, 404);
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
    ["/api/places/a/hidden", { method: "PUT", body: { hidden: true } }],
    ["/api/photos/a", { method: "PUT", body: JPEG, headers: { "Content-Type": "image/jpeg" } }],
    ["/api/photos/a", { method: "DELETE" }],
    ["/api/suggestions/x/photo", {}],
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
    { jerbertoRating: "4" }, { videoUrl: "javascript:alert(1)" }, { lat: 0, lng: 0 }, { lat: null }, { hidden: "yes" }, { writtenReview: 5 }, { burritoScore: 5.1 }, { burritoScore: "4" }, { rolledTacoScore: 4.25 }, { orderPrice: 0 }, { orderPrice: 18.505 }, { orderPrice: 201 }, { writtenReview: "x".repeat(2001) }, { oldReview: "a/b" },
  ];
  for (const changes of bad) assert.equal((await save("a", changes)).status, 400, JSON.stringify(changes));
  assert.equal((await call("/api/places/nope", { method: "PUT", token: "secret", body: BASE[0] })).status, 404);
  assert.deepEqual(db.data, {});
});

test("a written review is saved, shown to visitors and can be cleared", async (t) => {
  const { places, save } = await start(t);
  const review = async () => (await places()).find(({ id }) => id === "a").writtenReview;
  assert.equal((await save("a", { writtenReview: " Great salsa.\n\nGet the rolled tacos. " })).status, 200);
  assert.equal(await review(), "Great salsa.\n\nGet the rolled tacos.");
  await save("a", { writtenReview: "" });
  assert.equal(await review(), undefined);
});

test("a quick review changes only what was sent", async (t) => {
  const { call, places, save } = await start(t);
  const review = (id, body, token = "secret") => call(`/api/places/${id}/review`, { method: "PUT", token, body });
  assert.match(await (await call("/review")).text(), /noindex/);
  await save("a", { name: "Alpha", jerbertoRating: 3, burritoScore: 4.1, videoUrl: "https://example.com/a.mp4" });
  assert.equal((await review("a", { rolledTacoScore: 4.5, orderPrice: 18.5, writtenReview: "Crisp", name: "Changed", hidden: true })).status, 200);
  const [place] = await places();
  const { name, jerbertoRating, burritoScore, rolledTacoScore, orderPrice, writtenReview, videoUrl } = place;
  assert.deepEqual({ name, jerbertoRating, burritoScore, rolledTacoScore, orderPrice, writtenReview, videoUrl }, {
    name: "Alpha", jerbertoRating: 3, burritoScore: 4.1, rolledTacoScore: 4.5, orderPrice: 18.5, writtenReview: "Crisp", videoUrl: "https://example.com/a.mp4",
  });
  await review("a", { jerbertoRating: null });
  assert.equal((await places())[0].jerbertoRating, null);

  assert.equal((await review("a", { jerbertoRating: 9 })).status, 400);
  assert.equal((await review("a", { name: "Changed" })).status, 400);
  assert.equal((await review("nowhere", { jerbertoRating: 4 })).status, 404);
  assert.equal((await review("a", { jerbertoRating: 4 }, "wrong")).status, 401);
});

test("a video link from a spreadsheet brings its picture", async (t) => {
  const { call, places } = await start(t);
  const body = { videoUrl: "https://www.youtube.com/watch?v=abcdefgh" };
  assert.equal((await call("/api/places/a/review", { method: "PUT", token: "secret", body })).status, 200);
  const [place] = await places();
  assert.equal(place.youtubeId, "abcdefgh");
  assert.ok(place.photo);
  assert.equal((await call("/api/places/a/review", { method: "PUT", token: "secret", body: { videoUrl: "nope" } })).status, 400);
});

const HEADINGS = ["Restaurant", "Jerberto\u2019s Rating (0 to 5)", "Burrito score (0 to 5)", "Rolled taco score (0 to 5)", "Price for both (dollars)", "Written review", "Video link"];
const sheet = (...rows) => [[{ number: 1, cells: HEADINGS }, ...rows.map((cells, index) => ({ number: index + 2, cells }))]];

test("a spreadsheet's rows are sorted into new, existing, unchanged and wrong", () => {
  const nothing = { jerbertoRating: null, videoUrl: null };
  const places = [
    { ...BASE[0], ...nothing, jerbertoRating: 4.1, writtenReview: "Good" },
    { ...BASE[1], ...nothing },
    { ...BASE[1], ...nothing, id: "c", address: "3 Main St, Vista, CA 92083" },
    { id: "d", name: "Delta", address: "", ...nothing },
    { id: "e", name: "Echo", address: "", ...nothing, jerbertoRating: 3 },
  ];
  const { reviews, same, problems } = checkReviews(sheet(
    ["Alpha Tacos, 1 Main St, San Diego, CA 92101", 4.300000000000001, , , " $18.50 ", "Good", ""],
    ["beta burritos 3 main st vista ca 92083", "0", , , , " Line one\r\nLine two "],
    ["Beta Burritos", 4],
    ["Delta", 4.25],
    ["Delta", , , , 0],
    [, 4],
    ["Nowhere", 4],
    ["Echo", 3],
    ["Beta Burritos, 2 Main St, Encinitas, CA 92024"],
    ["Echo", 5],
    [],
  ), places);
  assert.deepEqual(reviews.map(({ row, place, changes, exists }) => [row, place.id, changes, exists]), [
    [2, "a", { jerbertoRating: 4.3, orderPrice: 18.5 }, true],
    [3, "c", { jerbertoRating: 0, writtenReview: "Line one\nLine two" }, false],
  ]);
  assert.equal(describeChanges(reviews[0]), "rating 4.1 \u2192 4.3, price $18.50");
  assert.equal(same, 1);
  assert.deepEqual(problems.map((text) => text.split(":")[0]), ["Row 4", "Row 5", "Row 6", "Row 7", "Row 8", "Row 11"]);
  assert.match(problems[0], /2 places/);
  assert.match(problems[1], /4\.25/);

  assert.throws(() => checkReviews([[{ number: 1, cells: ["Restaurant", "Already reviewed"] }]], places), /template/);
  assert.match(checkReviews([[{ number: 1, cells: HEADINGS.slice(0, 6) }]], places).problems[0], /Video link/);
});

test("the downloaded template lists the restaurants in the guide", async () => {
  const file = fs.readFileSync(require.resolve("../public/review-template.xlsx"));
  const places = [{ ...BASE[1], name: "B & <Sons>", jerbertoRating: 4 }, { ...BASE[0], jerbertoRating: null }, { id: "h", name: "Gone", hidden: true }];
  const filled = await fillTemplate(new Uint8Array(file).buffer, places);
  const files = await unzip(await filled.arrayBuffer());
  const read = (path) => new TextDecoder().decode(files.get(path));
  const rows = [...read("xl/worksheets/sheet3.xml").matchAll(/<t>([^<]*)<\/t>/g)].map(([, text]) => text);
  assert.deepEqual(rows.slice(2), ["Alpha Tacos, 1 Main St, San Diego, CA 92101", "B &amp; &lt;Sons&gt;, 2 Main St, Encinitas, CA 92024", "Yes"]);
  assert.match(read("xl/worksheets/sheet1.xml"), /Restaurants!\$A\$2:\$A\$3</);
  for (const heading of HEADINGS) assert.ok(read("xl/worksheets/sheet1.xml").includes(heading.replace("\u2019", "'")), heading);
});

test("the burrito and rolled taco scores and the price are optional, shown and can be cleared", async (t) => {
  const { call, places, save } = await start(t);
  const fields = async () => {
    const { burritoScore, rolledTacoScore, orderPrice, page } = (await places())[0];
    return { burritoScore, rolledTacoScore, orderPrice, hasPage: Boolean(page) };
  };
  const nothing = { burritoScore: undefined, rolledTacoScore: undefined, orderPrice: undefined, hasPage: false };
  await save("a", { orderPrice: 18.5 });
  assert.deepEqual(await fields(), { ...nothing, orderPrice: 18.5 }); // a price is not a review
  assert.equal((await save("a", { burritoScore: 4.6, rolledTacoScore: 0, orderPrice: 18.5 })).status, 200);
  assert.deepEqual(await fields(), { burritoScore: 4.6, rolledTacoScore: 0, orderPrice: 18.5, hasPage: true });
  for (const path of ["/", (await places())[0].page]) {
    const html = await (await call(path)).text();
    for (const value of ["4.6", "0.0", "$18.50"]) assert.ok(html.includes(`<dd>${value}</dd>`), `${path} ${value}`);
  }
  await save("a", { jerbertoRating: 4 });
  assert.deepEqual(await fields(), { ...nothing, hasPage: true });
  assert.ok(!(await (await call("/")).text()).includes('class="order"'));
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
  assert.equal((await suggest({ ...good, note: "x".repeat(1_000_000) })).status, 413);
  assert.equal((await call("/api/suggestions", { method: "POST" })).status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await suggest(good)).status, 201);
  assert.equal((await suggest(good)).status, 429);
  assert.equal((await suggest(good, "2.2.2.2")).status, 201);
  assert.doesNotMatch(JSON.stringify(db.data), /1\.1\.1\.1/);
  for (let i = 0; i < 300; i++) db.data.suggestions[`old-${i}`] = good;
  assert.equal((await suggest(good, "3.3.3.3")).status, 503);
});

test("a visitor's photo shows only after Jerberto approves it", async (t) => {
  const { call, places, db, save } = await start(t);
  const send = (body) => call("/api/suggestions", { method: "POST", body: { photo: visitorJpeg().toString("base64"), photoRights: true, ...body } });
  const editor = async () => (await call("/api/editor", { token: "secret" })).json();
  const place = async (id) => (await places()).find((candidate) => candidate.id === id);

  assert.equal((await send({ placeId: "a", name: "ignored" })).status, 201);
  assert.equal((await place("a")).photo, null);
  const [waiting] = (await editor()).suggestions;
  assert.deepEqual([waiting.name, waiting.placeId, waiting.photo], ["Alpha Tacos", "a", true]);
  const preview = await call(`/api/suggestions/${waiting.id}/photo`, { token: "secret" });
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), visitorJpeg());

  await save("a", { videoUrl: "https://youtu.be/first-video" });
  const approved = await (await save("a", { videoUrl: "https://youtu.be/first-video", suggestion: waiting.id, usePhoto: true })).json();
  assert.equal(approved.visitorPhoto, true);
  assert.deepEqual(Buffer.from(await (await call(approved.photo)).arrayBuffer()), visitorJpeg());
  assert.match(db.data.photos.a.date, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual([db.data.suggestions, db.data.suggestionPhotos], [{}, {}]);
  assert.equal((await save("a", { suggestion: waiting.id, usePhoto: true })).status, 409);

  // Taking it down brings back the video's picture.
  await save("a", { videoUrl: "https://youtu.be/first-video", jerbertoRating: 4 });
  assert.equal((await place("a")).photo, approved.photo);
  const removed = await (await call("/api/photos/a", { method: "DELETE", token: "secret" })).json();
  assert.equal(removed.visitorPhoto, undefined);
  assert.deepEqual(Buffer.from(await (await call(removed.photo)).arrayBuffer()), STILL);

  // A new restaurant can be added without its photo, and dismissing deletes both.
  await send({ name: "Tacos Nuevos", area: "Vista" });
  await send({ name: "Spam", area: "Vista" });
  const [first, second] = (await editor()).suggestions;
  const { id, ...details } = { ...BASE[0], name: "Tacos Nuevos", suggestion: first.id };
  assert.equal((await (await call("/api/places", { method: "POST", token: "secret", body: details })).json()).photo, null);
  await call(`/api/suggestions/${second.id}`, { method: "DELETE", token: "secret" });
  assert.deepEqual([db.data.suggestions, db.data.suggestionPhotos], [{}, {}]);
});

test("visitor photos need permission, a real picture and room", async (t) => {
  const { call, db, save } = await start(t);
  let visitors = 0;
  const send = (body) => call("/api/suggestions", {
    method: "POST", headers: { "CF-Connecting-IP": `v${++visitors}` },
    body: { placeId: "a", photo: visitorJpeg().toString("base64"), photoRights: true, ...body },
  });
  await save("b", { hidden: true });
  const bad = [
    { photoRights: undefined }, { photoRights: "true" }, { photo: undefined }, { photo: 5 }, { photo: "<svg>" }, { placeId: "nope" }, { placeId: "b" },
    { photo: JPEG.toString("base64") }, { photo: visitorJpeg({ width: 1001 }).toString("base64") },
    { photo: visitorJpeg({ extra: Array(10).fill(segment(0xdb, Buffer.alloc(65_000))) }).toString("base64") },
  ];
  for (const body of bad) assert.equal((await send(body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal((await send({ photo: "x".repeat(1_000_000) })).status, 413);
  assert.equal(db.data.suggestionPhotos, undefined);
  db.data.suggestionPhotos = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`old-${i}`, {}]));
  assert.equal((await send()).status, 503);
  assert.equal((await send({ placeId: undefined, photo: undefined, name: "Tacos", area: "Vista" })).status, 201); // no photo, so still welcome
});

const ANA = { username: "Ana_1", email: "ana@example.com", password: "long enough" };

test("a visitor signs up, confirms the address, rates, changes it and takes it back", async (t) => {
  const { browser, places, firebase, db, save } = await start(t);
  const ana = browser();
  const rating = async () => (await places())[0].visitorRating;
  const rate = (value, id = "a") => ana(`/api/places/${id}/rating`, "PUT", { rating: value });
  assert.equal((await rate(4)).status, 401);
  const signedUp = await ana("/api/account", "POST", ANA);
  assert.match(signedUp.set, /^__Host-session=.*; Path=\/;.* HttpOnly; Secure; SameSite=Strict$/);
  assert.deepEqual(signedUp.user, { username: "Ana_1", ratings: {}, confirmed: false });
  assert.equal((await rate(4)).status, 403);
  await ana("/api/account/confirmation", "POST");
  assert.deepEqual(firebase.emails, [["VERIFY_EMAIL", ANA.email], ["VERIFY_EMAIL", ANA.email]]);
  [...firebase.users.values()][0].emailVerified = true;

  assert.deepEqual((await rate(4.3)).visitorRating, { average: 4.3, count: 1 });
  assert.deepEqual((await rate(0)).visitorRating, { average: 0, count: 1 });
  await rate(4.5);
  await save("a", { jerbertoRating: 2 }); // doesn't touch the visitors' ratings
  assert.deepEqual(await rating(), { average: 4.5, count: 1 });
  for (const bad of [5.1, -1, 4.55, "4", undefined]) assert.equal((await rate(bad)).status, 400, String(bad));
  assert.equal((await rate(4, "nope")).status, 404);
  await save("b", { hidden: true });
  assert.equal((await rate(4, "b")).status, 404);
  assert.deepEqual((await ana("/api/account", "GET")).user, { username: "Ana_1", ratings: { a: 4.5 }, confirmed: true });
  assert.equal((await rate(null)).visitorRating, null);
  assert.equal(await rating(), undefined);
  assert.doesNotMatch(JSON.stringify(db.data), /long enough|example\.com/);
});

test("averages several visitors, and deleting an account removes its ratings", async (t) => {
  const { browser, places, firebase, db } = await start(t);
  const visitors = [];
  for (const [name, value] of [["one", 5], ["two", 4], ["three", 3.3]]) {
    const visitor = browser();
    await visitor("/api/account", "POST", { ...ANA, username: name, email: `${name}@example.com` });
    firebase.users.forEach((user) => (user.emailVerified = true));
    await visitor("/api/places/a/rating", "PUT", { rating: value });
    visitors.push(visitor);
  }
  assert.deepEqual((await places())[0].visitorRating, { average: 4.1, count: 3 });
  assert.equal((await visitors[0]("/api/account", "DELETE")).status, 200);
  assert.deepEqual((await places())[0].visitorRating, { average: 3.65, count: 2 });
  assert.equal((await visitors[0]("/api/account", "GET")).user, null);
  assert.deepEqual([firebase.users.size, Object.keys(db.data.usernames)], [2, ["two", "three"]]);
});

test("signs in with a username or email address, and out again", async (t) => {
  const { browser, call, firebase } = await start(t);
  await browser()("/api/account", "POST", ANA);
  const signIn = (login, password = ANA.password) => browser()("/api/session", "POST", { login, password });
  assert.equal((await signIn("ANA_1")).user.username, "Ana_1");
  assert.equal((await signIn(ANA.email)).status, 200);
  const wrong = await Promise.all([signIn("ana_1", "wrong"), signIn("nobody"), signIn("no@example.com"), signIn("a/b"), signIn("__x__")]);
  assert.deepEqual(new Set(wrong.map(({ status, error }) => `${status} ${error}`)).size, 1);
  assert.equal(wrong[0].status, 401);
  const visitor = browser();
  await visitor("/api/session", "POST", { login: "ana_1", password: ANA.password });
  await visitor("/api/session", "DELETE");
  assert.equal((await visitor("/api/account", "GET")).user, null);

  const reset = (email) => browser()("/api/account/reset", "POST", { email });
  assert.deepEqual(await reset(ANA.email), await reset("nobody@example.com"));
  assert.deepEqual(firebase.emails.at(-1), ["PASSWORD_RESET", ANA.email]);
  const guess = () => call("/api/session", { method: "POST", body: { login: "ana_1", password: "guess" }, headers: { "CF-Connecting-IP": "9.9.9.9" } });
  for (let i = 0; i < 20; i++) assert.equal((await guess()).status, 401);
  assert.equal((await guess()).status, 429);
});

test("rejects bad sign-ups and leaves nothing behind", async (t) => {
  const { browser, firebase, db } = await start(t);
  const signUp = (changes) => browser()("/api/account", "POST", { ...ANA, ...changes });
  for (const bad of [{ username: "ab" }, { username: "a b c" }, { username: "__x__" }, { username: "x".repeat(21) }, { email: "ana" }, { email: null }, { password: "short" }, { password: 5 }]) {
    assert.equal((await signUp(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual([firebase.users.size, db.data], [0, {}]);
  assert.equal((await signUp()).status, 200);
  assert.equal((await signUp({ username: "ANA_1", email: "other@example.com" })).status, 409);
  assert.equal((await signUp({ username: "other" })).status, 409);
  // Two people taking the same name at the same moment.
  const both = await Promise.all([signUp({ username: "same", email: "x@example.com" }), signUp({ username: "same", email: "y@example.com" })]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
  assert.deepEqual([firebase.users.size, Object.keys(db.data.users).length], [2, 2]);
});

test("without the Firebase key, accounts are closed and the rest works", async (t) => {
  const { browser, places } = await start(t, { withAccounts: false });
  assert.deepEqual((await browser()("/api/account", "GET")).available, false);
  assert.equal((await browser()("/api/account", "POST", ANA)).status, 503);
  assert.equal((await browser()("/api/places/a/rating", "PUT", { rating: 4 })).status, 503);
  assert.equal((await places()).length, 2);
});

test("cleaning a photo removes everything but the picture", () => {
  const hidden = [segment(0xe1, Buffer.from("Exif GPS")), segment(0xfe, Buffer.from("comment GPS")), segment(0xe2, Buffer.from("GPS"))];
  const dirty = Buffer.concat([visitorJpeg({ extra: hidden }), Buffer.from("GPS after the end")]);
  assert.deepEqual(cleanJpeg(dirty, 1000), visitorJpeg());
  assert.equal(cleanJpeg(visitorJpeg({ end: [] }), 1000), null);
  for (let length = 0; length < visitorJpeg().length; length++) assert.equal(cleanJpeg(visitorJpeg().subarray(0, length), 1000), null);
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
  assert.deepEqual(links.map(isShort), [false, false, true, false]);
  assert.equal(isShort("https://v.example/shorts/abc_DEF-123"), false);
});

test("uses the upright picture for Shorts only", async (t) => {
  const { save, stills } = await start(t);
  await save("a", { videoUrl: "https://youtube.com/shorts/first-video" });
  await save("b", { videoUrl: "https://youtu.be/second-video" });
  await save("b", { videoUrl: "https://youtube.com/shorts/missing-video" });
  assert.deepEqual(stills.map((url) => url.replace("https://i.ytimg.com/vi/", "")), [
    "first-video/oardefault.jpg", "second-video/maxresdefault.jpg",
    "missing-video/oardefault.jpg", "missing-video/oar2.jpg", "missing-video/maxresdefault.jpg", "missing-video/hqdefault.jpg",
  ]);
});

test("tells the page which videos are upright", async (t) => {
  const { save } = await start(t);
  assert.equal((await (await save("a", { videoUrl: "https://youtube.com/shorts/abc_DEF-123?si=x" })).json()).upright, true);
  assert.equal((await (await save("a", { videoUrl: "https://youtu.be/abc_DEF-123" })).json()).upright, undefined);
});

test("every page has the same menu, and its links work", async (t) => {
  const { call, save } = await start(t);
  await save("a", { jerbertoRating: 4 }); // gives its city a page
  const menuOf = async (page) => /<details class="menu">.*?<\/details>/s.exec(await (await call(page)).text())?.[0];
  const menu = await menuOf("/");
  const links = [...menu.matchAll(/href="(\/[^"#]*)/g)].map(([, link]) => link);
  for (const page of ["/mexican-food/san-diego", ...links]) assert.equal(await menuOf(page), menu, page);
});

test("labels paid product links, and only those", async (t) => {
  const { call } = await start(t);
  const html = await (await call("/kitchen.html")).text();
  const cards = html.split('<article class="card">').slice(1);
  assert.ok(cards.length > 0);
  for (const card of cards) assert.equal(card.includes('rel="sponsored noopener"'), card.includes("<span>Paid link</span>"));
  for (const link of html.match(/https:\/\/www\.amazon\.com[^"]*/g)) assert.match(link, /\?tag=jerbertos-20$/);
  assert.match(html, /link marked “Paid link”, Jerberto’s earns a commission/);
});

test("the merch page's pictures load, and its Buy buttons only go to a secure shop", async (t) => {
  const { call } = await start(t);
  const html = await (await call("/merch.html")).text();
  const cards = html.split('<article class="card">').slice(1);
  assert.ok(cards.length > 0);
  for (const card of cards) {
    assert.equal((await call(`/${/src="([^"]+)"/.exec(card)[1]}`)).status, 200);
    const link = /<a class="buy"[^>]*>/.exec(card)[0];
    if (link.includes("href=")) assert.match(link, /href="https:\/\/[^"]+"/); // the links are added once the shop exists
  }
});

test("counts visits and page views, and keeps only totals", async (t) => {
  let time = Date.parse("2027-01-01T07:30:00Z"); // still December 31 in San Diego
  const { db, visits, call } = await start(t, { now: () => time });
  const open = (path, from, headers = {}) => call("/api/visits", {
    method: "POST", body: { path, from }, headers: { "User-Agent": "Mozilla/5.0 (iPhone)", "CF-Connecting-IP": "203.0.113.9", ...headers },
  });
  assert.equal((await open("/", "www.google.com")).status, 204);
  await open("/terms.html", "127.0.0.1"); // from the site itself, so the same visit
  await open("/", "www.google.com", { "User-Agent": "Googlebot/2.1" });
  await open("/no-such-page", "");
  await open("/", { not: "text" });
  time += 3_600_000; // January 1
  await open("/", "");

  assert.equal((await call("/api/visits")).status, 401);
  const report = await (await call("/api/visits", { token: "secret" })).json();
  assert.deepEqual(report, {
    today: { visits: 1, views: 1 }, last30Days: { visits: 2, views: 3 }, since: "2026-12-31",
    months: [{ month: "2027-01", visits: 1, views: 1 }, { month: "2026-12", visits: 1, views: 2 }],
    pages: [["/", 1]], sources: [["Typed in, saved or unknown", 1]],
  });
  assert.deepEqual(db.data.visits["2026-12"], {
    days: { "2026-12-31": { visits: 1, views: 2 } }, pages: { "/": 1, "/terms.html": 1 }, sources: { Google: 1 },
  });

  // Nothing is lost or counted twice while the database is away.
  const { runTransaction } = db;
  db.runTransaction = async () => { throw new Error("Firestore is away"); };
  await open("/", "l.instagram.com");
  await assert.rejects(visits.save());
  db.runTransaction = runTransaction;
  await visits.save();
  await visits.save();
  assert.deepEqual(db.data.visits["2027-01"].days, { "2027-01-01": { visits: 2, views: 2 } });
});

test("the weekly summary's key opens only the totals", async (t) => {
  const key = "summary-key";
  const { call, save } = await start(t, {
    now: () => Date.parse("2027-01-11T18:41:00Z"),
    summaryKeyHash: crypto.createHash("sha256").update(key).digest("hex"),
    data: {
      visits: {
        "2026-12": { days: { "2026-12-27": { visits: 50, views: 50 }, "2026-12-31": { visits: 2, views: 3 } }, pages: { "/": 53 }, sources: { Google: 52 } },
        "2027-01": {
          days: { "2027-01-03": { visits: 1, views: 1 }, "2027-01-04": { visits: 4, views: 6 }, "2027-01-10": { visits: 1, views: 1 }, "2027-01-11": { visits: 9, views: 9 } },
          pages: { "/": 17 }, sources: { Google: 10, Instagram: 5 },
        },
      },
      suggestions: { x: { name: "Secret name", area: "b", note: "", date: "2027-01-05" }, y: { name: "c", area: "d", note: "", date: "2027-01-06", photo: true } },
      users: { u: { username: "someone", ratings: {} } },
    },
  });
  assert.deepEqual(await (await call("/api/summary", { token: key })).json(), {
    visits: {
      since: "2026-12-27",
      lastWeek: { from: "2027-01-04", to: "2027-01-10", visits: 5, views: 7 },
      weekBefore: { from: "2026-12-28", to: "2027-01-03", visits: 3, views: 4 },
      pages: { "/": 70 }, sources: { Google: 62, Instagram: 5 },
    },
    waiting: { photos: 1, suggestions: 1 }, accounts: 1,
  });
  assert.equal((await call("/api/editor", { token: key })).status, 401);
  assert.equal((await save("a", {}, key)).status, 401);
  assert.equal((await call("/api/summary")).status, 401);
  for (let i = 0; i < 20; i++) await call("/api/summary", { token: "guess" });
  assert.equal((await call("/api/summary", { token: key })).status, 429);
  const closed = await start(t);
  assert.equal((await closed.call("/api/summary", { token: key })).status, 401);
});

test("directions open the right place in each map app", () => {
  const place = BASE[0];
  const address = "1%20Main%20St%2C%20San%20Diego%2C%20CA%2092101";
  const url = (app, changes, agent) => directionsUrl(app, { ...place, ...changes }, agent);
  assert.equal(url("Google Maps"), `https://www.google.com/maps/dir/?api=1&destination=Alpha%20Tacos%2C%20${address}`);
  assert.equal(url("Waze"), `https://waze.com/ul?q=${address}&ll=32.71,-117.16&navigate=yes`);
  assert.equal(url("Waze", { address: "", lat: "", lng: "" }), "https://waze.com/ul?q=Alpha%20Tacos%2C%20San%20Diego%20County&navigate=yes");
  const iPhone = (version) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${version} like Mac OS X)`;
  assert.equal(url("Apple Maps", {}, iPhone("18_6")), `https://maps.apple.com/directions?destination=${address}`);
  assert.equal(url("Apple Maps", {}, iPhone("17_5")), `https://maps.apple.com/?daddr=${address}`);
  assert.equal(url("Apple Maps", {}, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.1 Safari/605.1.15"), `https://maps.apple.com/directions?destination=${address}`);
});

test("only phones and tablets are asked for a map app", () => {
  const kind = (userAgent, maxTouchPoints = 0, touchOnly = false) => mobileKind({ userAgent, maxTouchPoints }, touchOnly);
  assert.equal(kind("iPhone", 5, true), "apple");
  assert.equal(kind("Macintosh", 5), "apple"); // an iPad
  assert.equal(kind("Macintosh"), null);
  assert.equal(kind("Linux; Android 16", 5, true), "other");
  assert.equal(kind("X11; Linux x86_64", 5, true), "other"); // an Android tablet
  assert.equal(kind("Windows NT 10.0", 10), null); // a laptop with a touch screen
});

test("distances are in miles and close to the real ones", () => {
  const sanDiego = { lat: 32.7157, lng: -117.1611 };
  const escondido = { lat: 33.1192, lng: -117.0864 }; // 28.2 miles away
  assert.equal(milesText(distance(sanDiego, escondido)), "28 mi");
  assert.equal(milesText(0.05), "Under 0.1 mi");
  assert.equal(milesText(1.609 * 2.34), "2.3 mi");
  assert.equal(milesText(1.609 * 9.96), "10 mi");
});

const entry = ({ id, title, channel = "our-channel", short = true }) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId>
  <yt:channelId>${channel}</yt:channelId><title>${title}</title>
  <link rel="alternate" href="https://www.youtube.com/${short ? "shorts/" : "watch?v="}${id}"/><published>2027-01-02T01:00:00+00:00</published></entry>`;
const feedOf = (...entries) => `<?xml version="1.0"?><feed><title>Jerberto’s</title>${entries.map(entry).join("")}</feed>`;

test("every restaurant's suggested video title leads back to it", () => {
  const sample = restaurants.filter((place, number) => number % 10 === 0 || /roberto|rubio|los tacos/i.test(place.name));
  for (const place of sample) {
    const title = videoTitle(place, restaurants);
    assert.ok(title && title.length <= 100, place.name);
    const match = matchVideo(title, restaurants);
    assert.ok(match.clear && match.places[0].id === place.id, title);
  }
});

test("a video title only counts as clear if it says which restaurant it is", () => {
  const place = (id, name, address) => ({ id, name, address });
  const places = [
    place("1", "Roberto's Taco Shop", "10 Scott St, San Diego, CA 92106"), place("2", "Roberto's Taco Shop", "20 W Main St Ste 5, San Diego, CA 92101"),
    place("3", "Roberto's Taco Shop", "30 Broadway, Vista, CA 92084"), place("4", "Roberto's Taco Shop Rancho Bernardo", "40 Bernardo Center Dr, San Diego, CA 92128"),
    place("5", "Birrieria", "50 Newton Ave, San Diego, CA 92113"), place("6", "Los Tacos", "60 A St, Vista, CA 92084"), place("7", "Los Tacos Locos", "70 B St, Vista, CA 92084"),
  ];
  const check = (title, ids, clear) => {
    const match = matchVideo(title, places);
    assert.deepEqual([match.places.map(({ id }) => id).join(""), match.clear], [ids, clear], title);
  };
  check("ROBERTO’S TACO SHOP, Vista | Review", "3", true);
  check("Roberto's Taco Shop, West Main Street", "2", true);
  check("Roberto's Taco Shop, Bernardo Center Dr", "4", true);
  check("Roberto's Taco Shop, San Diego", "12", false);
  check("Roberto's Taco Shop", "123", false);
  check("Los Tacos Locos, Vista", "7", true);
  check("Best birrieria in San Diego", "5", false);
  check("Birrieria vs Los Tacos, Vista", "6", false);
  check("My salsa recipe", "", false);
});

test("the caption has what is saved and fits on Instagram", () => {
  const place = { name: "Alpha", address: "1 Main St", jerbertoRating: 4.5, burritoScore: 4, orderPrice: 18.5, writtenReview: "Great salsa", page: "/restaurants/alpha" };
  assert.match(videoCaption(place), /^Alpha, 1 Main St\nJerberto’s Rating: 4\.5 out of 5\nCarne asada burrito: 4\.0\nPrice for both: \$18\.50\n\nGreat salsa\n\n.*jerbertos\.com\/restaurants\/alpha\n/);
  assert.ok(videoCaption({ ...place, writtenReview: "x".repeat(2000) }).length <= 2200);
  assert.ok(!videoCaption({ name: "Alpha", address: "", jerbertoRating: null }).includes("Rating"));
});

test("puts a new YouTube review on the restaurant its title names", async (t) => {
  const { videos, places, save, call, db } = await start(t);
  const urls = async () => Object.fromEntries((await places()).map(({ id, videoUrl }) => [id, videoUrl]));
  const waiting = async () => (await (await call("/api/editor", { token: "secret" })).json()).videos;

  await videos.read(feedOf({ id: "salsa-video", title: "My salsa" }, { id: "other-video", title: "Alpha Tacos, San Diego", channel: "another" }));
  assert.deepEqual(await urls(), { a: null, b: null });
  assert.equal(db.data.youtubeVideos, undefined);

  // The newest comes first in the feed, and the title is corrected later.
  await videos.read(feedOf({ id: "alpha-video2", title: "Alpha Tacos, San Diego again" }, { id: "alpha-video1", title: "Alpha Tacos, San Diego &amp; more" }, { id: "beta-video", title: "Beta Burritos" }));
  assert.deepEqual(await urls(), { a: "https://www.youtube.com/shorts/alpha-video1", b: null });
  assert.ok((await places()).find(({ id }) => id === "a").photo);
  assert.deepEqual((await waiting()).map(({ id, placeIds }) => [id, placeIds]), [["beta-video", ["b"]], ["alpha-video2", ["a"]]]);
  await videos.read(feedOf({ id: "beta-video", title: "Beta Burritos, Encinitas" }));
  assert.equal((await urls()).b, "https://www.youtube.com/shorts/beta-video");

  const chosen = await call("/api/videos/alpha-video2", { method: "PUT", token: "secret", body: { placeId: "a" } });
  assert.equal((await chosen.json()).youtubeId, "alpha-video2");
  assert.deepEqual(await waiting(), []);
  assert.equal((await call("/api/videos/alpha-video2", { method: "PUT", token: "secret", body: { placeId: "b" } })).status, 404);
  assert.equal((await call("/api/videos/alpha-video2", { method: "DELETE" })).status, 401);

  // An editing page that was opened earlier doesn't know the video and doesn't send it.
  await save("b", { jerbertoRating: 4 });
  assert.equal((await urls()).b, "https://www.youtube.com/shorts/beta-video");
  // What Jerberto removes stays removed.
  await save("b", { videoUrl: null });
  await videos.read(feedOf({ id: "beta-video", title: "Beta Burritos, Encinitas" }));
  assert.equal((await urls()).b, null);
});

test("a dismissed video comes back only with a new title", async (t) => {
  const { videos, call } = await start(t);
  const waiting = async () => (await (await call("/api/editor", { token: "secret" })).json()).videos.length;
  await videos.read(feedOf({ id: "alpha-video", title: "Alpha Tacos" }));
  assert.equal(await waiting(), 1);
  assert.equal((await call("/api/videos/alpha-video", { method: "DELETE", token: "secret" })).status, 200);
  await videos.read(feedOf({ id: "alpha-video", title: "Alpha Tacos" }));
  assert.equal(await waiting(), 0);
  await videos.read(feedOf({ id: "alpha-video", title: "Alpha Tacos!" }));
  assert.equal(await waiting(), 1);
});

test("a Short added with another kind of link gets the upright player", async (t) => {
  const { videos, save, places } = await start(t);
  await save("a", { videoUrl: "https://youtu.be/alpha-video" });
  await videos.read(feedOf({ id: "alpha-video", title: "Lunch" }));
  const [place] = await places();
  assert.deepEqual([place.videoUrl, place.upright], ["https://www.youtube.com/shorts/alpha-video", true]);
});

test("only takes signed notices, and only for Jerberto's channel", async (t) => {
  const { videos, call, places } = await start(t);
  const ask = (topic, mode = "subscribe") => call(`/api/youtube?${new URLSearchParams({ "hub.mode": mode, "hub.topic": topic, "hub.challenge": "12345" })}`);
  const answer = await ask(videos.topic);
  assert.deepEqual([answer.status, await answer.text()], [200, "12345"]);
  assert.match(answer.headers.get("content-type"), /^text\/plain/);
  assert.equal((await ask("https://example.com")).status, 404);
  assert.equal((await ask(videos.topic, "unsubscribe")).status, 404);

  const body = Buffer.from(feedOf({ id: "alpha-video", title: "Alpha Tacos, San Diego", short: false }));
  const send = (signature) => call("/api/youtube", { method: "POST", body, headers: { "Content-Type": "application/atom+xml", ...(signature && { "X-Hub-Signature": signature }) } });
  for (const wrong of [null, "sha1=abc", `sha1=${"0".repeat(40)}`]) assert.equal((await send(wrong)).status, 204);
  assert.equal((await places())[0].videoUrl, null);
  const secret = crypto.createHmac("sha256", "secret").update("youtube notices").digest("hex");
  assert.equal((await send(`sha1=${crypto.createHmac("sha1", secret).update(body).digest("hex")}`)).status, 204);
  assert.equal((await places())[0].videoUrl, "https://www.youtube.com/shorts/alpha-video"); // found out by asking YouTube
});
