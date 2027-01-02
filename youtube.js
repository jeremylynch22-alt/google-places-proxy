const HOSTS = new Set(["youtube.com", "youtube-nocookie.com"]);

function youtubeId(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  const host = hostname.replace(/^(www|m)\./, "");
  const id = host === "youtu.be"
    ? pathname.split("/")[1]
    : HOSTS.has(host) && (searchParams.get("v") || /^\/(?:shorts|embed|live)\/([^/]+)/.exec(pathname)?.[1]);
  return /^[\w-]{6,20}$/.test(id || "") ? id : null;
}

// A Shorts link means the video is upright. YouTube's other links don't say.
function isShort(url) {
  return Boolean(youtubeId(url)) && new URL(url).pathname.startsWith("/shorts/");
}

const unescapeXml = (text) => text.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (_, decimal, hex, name) =>
  (name ? { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[name.toLowerCase()] : String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16))));

// The videos in a channel's feed or in a notice about it, the oldest first.
function feedVideos(xml) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, entry]) => {
    const value = (tag) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(entry)?.[1] ?? "";
    return {
      id: value("yt:videoId"),
      channel: value("yt:channelId"),
      title: unescapeXml(value("title")).trim(),
      date: value("published").slice(0, 10),
      isShort: /<link[^>]*href="[^"]*\/shorts\//.test(entry),
    };
  }).filter(({ id, title }) => /^[\w-]{6,20}$/.test(id) && title).reverse();
}

// For a video whose link doesn't say. YouTube sends other videos on from a Shorts address to their own.
async function opensAsShort(id, fetch = globalThis.fetch) {
  const options = { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) };
  const response = await fetch(`https://www.youtube.com/shorts/${id}`, options).catch(() => null);
  return response?.status === 200;
}

const MAX_STILL_BYTES = 900_000; // Firestore holds up to 1 MB

// The video's preview picture, or null. The large one is missing for some videos.
// For Shorts, "oardefault" is the upright cover, which many don't have, and "oar2" an upright picture
// from the middle of the video. The others are wide, with dark sides.
async function videoStill(url, fetch = globalThis.fetch) {
  const id = youtubeId(url);
  for (const size of [...(isShort(url) ? ["oardefault", "oar2"] : []), "maxresdefault", "hqdefault"]) {
    try {
      const response = await fetch(`https://i.ytimg.com/vi/${id}/${size}.jpg`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) continue;
      const still = Buffer.from(await response.arrayBuffer());
      if (still.length <= MAX_STILL_BYTES) return still;
    } catch (err) {
      console.error("Video picture failed:", err.message);
    }
  }
  return null;
}

module.exports = { youtubeId, isShort, feedVideos, opensAsShort, videoStill };
