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

const MAX_STILL_BYTES = 900_000; // Firestore holds up to 1 MB

// The video's preview picture, or null. The large one is missing for some videos.
// For Shorts, "oardefault" is the upright picture. The others are wide, with dark sides.
async function videoStill(url, fetch = globalThis.fetch) {
  const id = youtubeId(url);
  for (const size of [...(isShort(url) ? ["oardefault"] : []), "maxresdefault", "hqdefault"]) {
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

module.exports = { youtubeId, isShort, videoStill };
