// Client for Google's Places API (New).
// Google allows storing place IDs, but not names, addresses, ratings or photos,
// so nothing returned by searchPlaces or getPlace may be cached or saved.

const BASE_URL = "https://places.googleapis.com/v1";
const PAGE_SIZE = 20;

const PLACE_FIELDS = [
  "id",
  "displayName",
  "formattedAddress",
  "location",
  "rating",
  "photos",
  "googleMapsUri",
  "businessStatus",
];
const DETAILS_FIELDS = PLACE_FIELDS.join(",");
const SEARCH_FIELDS = [...PLACE_FIELDS.map((field) => `places.${field}`), "nextPageToken"].join(",");

const PHOTO_NAME = /^places\/[\w-]+\/photos\/[\w-]+$/;

function createGooglePlaces({ apiKey, fetch = globalThis.fetch }) {
  async function call(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": apiKey, ...options.headers },
      signal: AbortSignal.timeout(10000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`Google Places error ${response.status}: ${body.error?.message || "no details"}`);
    }
    return body;
  }

  function search({ textQuery, area, pageToken, fields }) {
    return call(`${BASE_URL}/places:searchText`, {
      method: "POST",
      headers: { "X-Goog-FieldMask": fields },
      body: JSON.stringify({
        textQuery,
        pageSize: PAGE_SIZE,
        ...(pageToken && { pageToken }),
        locationRestriction: {
          rectangle: {
            low: { latitude: area.south, longitude: area.west },
            high: { latitude: area.north, longitude: area.east },
          },
        },
      }),
    });
  }

  return {
    // Billed per call (Text Search Enterprise).
    async searchPlaces({ textQuery, area, pageToken }) {
      const data = await search({ textQuery, area, pageToken, fields: SEARCH_FIELDS });
      return { places: data.places || [], nextPageToken: data.nextPageToken || null };
    },

    // Billed per call (Place Details Enterprise).
    getPlace(id) {
      return call(`${BASE_URL}/places/${encodeURIComponent(id)}`, { headers: { "X-Goog-FieldMask": DETAILS_FIELDS } });
    },

    // Free: asks for IDs only. Google returns at most 60 per area.
    async countPlaces({ textQuery, area }) {
      let count = 0;
      let pageToken;
      do {
        const data = await search({ textQuery, area, pageToken, fields: "places.id,nextPageToken" });
        count += (data.places || []).length;
        pageToken = data.nextPageToken;
      } while (pageToken);
      return count;
    },

    isPhotoName: (name) => typeof name === "string" && PHOTO_NAME.test(name),

    // Returns a short-lived image address that doesn't contain the API key.
    async photoUri(name) {
      const data = await call(`${BASE_URL}/${name}/media?maxWidthPx=400&skipHttpRedirect=true`);
      if (!data.photoUri) throw new Error("Google returned no photo address");
      return data.photoUri;
    },
  };
}

module.exports = { createGooglePlaces };
