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

// The video's preview picture, or null. The large one is missing for some videos.
async function videoStill(id, fetch = globalThis.fetch) {
  for (const size of ["maxresdefault", "hqdefault"]) {
    try {
      const response = await fetch(`https://i.ytimg.com/vi/${id}/${size}.jpg`, { signal: AbortSignal.timeout(5000) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
    } catch (err) {
      console.error("Video picture failed:", err.message);
    }
  }
  return null;
}

module.exports = { youtubeId, isShort, videoStill };
