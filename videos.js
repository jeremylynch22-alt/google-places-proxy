// Puts Jerberto's YouTube reviews on the site. YouTube sends a notice when a video is added or its title
// changes. Notices can get lost while the server sleeps or restarts, so it also reads the channel's feed.
//   youtubeVideos/{video ID}: { title, date, url, state }, for each video that names a restaurant.
//     state is "waiting" (for Jerberto to choose the restaurant) or "settled" (on the site, or dismissed).
//     A settled video is left alone until its title changes, so what Jerberto removes stays removed.
// One server runs at a time, so what it has read stays valid until it saves something.

const crypto = require("node:crypto");
const { SITE } = require("./pages");
const { matchVideo } = require("./public/video-match");
const { feedVideos, opensAsShort, isShort: isUprightLink, videoStill, youtubeId } = require("./youtube");

const HUB = "https://pubsubhubbub.appspot.com/subscribe";
const LEASE = 10 * 24 * 3600; // seconds, the longest the hub gives
const MINUTE = 60_000;
const FIRST_SUBSCRIPTION = 3 * MINUTE; // by then, a new version of the server gets the hub's question
const FEED_INTERVAL = 30 * MINUTE;

const link = (id, isUpright) => `https://www.youtube.com/${isUpright ? "shorts/" : "watch?v="}${id}`;

// Without a photo from Jerberto or a visitor, show a picture from the video.
async function savePicture(guide, place, fetch) {
  const video = place.videoUrl && youtubeId(place.videoUrl);
  if (["own", "visitor", video].includes(place.photoFrom)) return place;
  const still = video && (await videoStill(place.videoUrl, fetch));
  if (still) return guide.savePhoto(place.id, still, video);
  return place.photo ? guide.removePhoto(place.id) : place;
}

function createVideos({ db, guide, channel, key, fetch = globalThis.fetch }) {
  const topic = `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel}`;
  const feed = `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`;
  // Only the hub and this server know it. It doesn't give the editing password away.
  const secret = crypto.createHmac("sha256", key).update("youtube notices").digest("hex");
  const docs = db.collection("youtubeVideos");
  let saved = null;
  let queue = Promise.resolve();

  async function records() {
    saved ??= docs.get().then((all) => new Map(all.docs.map((doc) => [doc.id, doc.data()])));
    try {
      return await saved;
    } catch (err) {
      saved = null; // try again next time
      throw err;
    }
  }

  async function record(id, video) {
    const known = await records();
    await docs.doc(id).set(video);
    known.set(id, video);
  }

  // One at a time, so the same video can't be handled twice at once.
  function inTurn(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }

  const placeWith = (places, id) => places.find(({ videoUrl }) => videoUrl && youtubeId(videoUrl) === id);

  async function handle({ id, title, date, isShort }) {
    const known = (await records()).get(id);
    const places = await guide.list({ withHidden: true });
    let shownAt = placeWith(places, id);
    if (shownAt) {
      if (isShort && !isUprightLink(shownAt.videoUrl)) { // the page would show it in the wide player
        if (shownAt.photoFrom === id) await guide.removePhoto(shownAt.id);
        shownAt = await guide.save(shownAt.id, { videoUrl: link(id, true) });
      }
      if (!shownAt.photo) await savePicture(guide, shownAt, fetch); // a new video's picture can come later
      if (known?.state !== "settled" || known.title !== title) await record(id, { title, date, url: shownAt.videoUrl, state: "settled" });
      return;
    }
    if (known?.title === title) {
      if (isShort && known.state === "waiting" && !isUprightLink(known.url)) await record(id, { ...known, url: link(id, true) });
      return;
    }
    const match = matchVideo(title, places);
    if (!match.places.length) {
      if (known?.state === "waiting") await record(id, { ...known, title, state: "settled" });
      return;
    }
    const url = link(id, isShort || (await opensAsShort(id, fetch)));
    const [place] = match.places;
    const isClear = match.clear && !place.hidden && !place.videoUrl;
    if (isClear) await savePicture(guide, await guide.save(place.id, { videoUrl: url }), fetch);
    await record(id, { title, date, url, state: isClear ? "settled" : "waiting" });
  }

  const read = (xml) => inTurn(async () => {
    for (const video of feedVideos(xml)) if (video.channel === channel) await handle(video);
  });

  async function readFeed() {
    const response = await fetch(feed, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`YouTube answered ${response.status}`);
    await read(await response.text());
  }

  async function subscribe() {
    const body = new URLSearchParams({
      "hub.mode": "subscribe", "hub.topic": topic, "hub.callback": `${SITE}/api/youtube`,
      "hub.verify": "async", "hub.secret": secret, "hub.lease_seconds": LEASE,
    });
    const response = await fetch(HUB, { method: "POST", body, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`The hub answered ${response.status}`);
  }

  return {
    topic,
    read,
    readFeed,
    subscribe,

    isSigned(body, signature) {
      const given = /^sha1=([\da-f]{40})$/i.exec(signature || "")?.[1];
      const expected = crypto.createHmac("sha1", secret).update(body).digest();
      return Boolean(given) && crypto.timingSafeEqual(Buffer.from(given, "hex"), expected);
    },

    // With the restaurants each one may be about.
    async waiting() {
      const waiting = [...(await records())].filter(([, { state }]) => state === "waiting");
      const places = waiting.length ? await guide.list({ withHidden: true }) : [];
      return waiting.map(([id, { title, date, url }]) => ({
        id, title, date, url, placeIds: matchVideo(title, places).places.map((place) => place.id),
      })).sort((a, b) => a.date.localeCompare(b.date));
    },

    // Returns the restaurant with its video, or null if the video isn't waiting.
    choose: (id, placeId) => inTurn(async () => {
      const video = (await records()).get(id);
      if (video?.state !== "waiting") return null;
      const place = await savePicture(guide, await guide.save(placeId, { videoUrl: video.url }), fetch);
      await record(id, { ...video, state: "settled" });
      return place;
    }),

    dismiss: (id) => inTurn(async () => {
      const video = (await records()).get(id);
      if (video?.state === "waiting") await record(id, { ...video, state: "settled" });
    }),

    follow() {
      const attempt = (what, action) => () => action().catch((err) => console.error(`${what}:`, err.message));
      const check = attempt("The YouTube feed could not be read", readFeed);
      const renew = attempt("YouTube notices could not be asked for", subscribe);
      check();
      setInterval(check, FEED_INTERVAL).unref();
      setTimeout(renew, FIRST_SUBSCRIPTION).unref();
      setInterval(renew, 24 * 60 * MINUTE).unref();
    },
  };
}

module.exports = { createVideos, savePicture };
