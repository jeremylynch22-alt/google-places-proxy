// In-memory stand-ins for Google and Firestore.
const { createGooglePlaces } = require("../googlePlaces");

function inside(place, { low, high }) {
  const { latitude, longitude } = place.location;
  return latitude >= low.latitude && latitude < high.latitude && longitude >= low.longitude && longitude < high.longitude;
}

function fakeGoogle(places) {
  const state = { places, calls: [], fail: null };
  const fetch = async (url, { headers, body }) => {
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (state.fail) return json({ error: { message: state.fail } }, 403);
    if (url.includes("/media")) return json({ photoUri: "https://photos.example/1.jpg" });
    const fields = headers["X-Goog-FieldMask"];
    const id = /\/places\/([\w-]+)$/.exec(url)?.[1];
    if (id) {
      state.calls.push({ id, fields });
      const found = state.places.find((p) => p.id === id);
      return found ? json(found) : json({ error: { message: "Not found" } }, 404);
    }
    const request = JSON.parse(body);
    state.calls.push({ ...request, fields });
    const matches = state.places.filter((p) => inside(p, request.locationRestriction.rectangle)).slice(0, 60);
    const start = Number(request.pageToken || 0);
    const page = matches.slice(start, start + request.pageSize);
    return json({
      ...(page.length && { places: fields.startsWith("places.id,nextPageToken") ? page.map(({ id }) => ({ id })) : page }),
      ...(start + request.pageSize < matches.length && { nextPageToken: String(start + request.pageSize) }),
    });
  };
  state.client = createGooglePlaces({ apiKey: "server-key", fetch });
  state.paidCalls = () => state.calls.filter((call) => call.fields.includes("displayName")).length;
  return state;
}

function fakeDb(data = {}) {
  const snapshot = (name, id) => ({
    id,
    exists: data[name]?.[id] !== undefined,
    data: () => structuredClone(data[name][id]),
  });
  return {
    data,
    getAll: async (...refs) => refs.map((ref) => snapshot(ref.name, ref.id)),
    collection: (name) => ({
      get: async () => ({ docs: Object.keys(data[name] || {}).map((id) => snapshot(name, id)) }),
      doc: (id) => ({
        name,
        id,
        get: async () => snapshot(name, id),
        set: async (value, { merge } = {}) => {
          data[name] ??= {};
          data[name][id] = structuredClone(merge ? { ...data[name][id], ...value } : value);
        },
      }),
      where: (field, op, values) => ({
        get: async () => ({
          docs: Object.keys(data[name] || {}).map((id) => snapshot(name, id)).filter((doc) => values.includes(doc.data()[field])),
        }),
      }),
    }),
  };
}

function place(id, lat, lng, zip, extra = {}) {
  return {
    id,
    displayName: { text: `Taqueria ${id}` },
    formattedAddress: `1 Main St, San Diego, CA ${zip}, USA`,
    location: { latitude: lat, longitude: lng },
    rating: 4.4,
    ...extra,
  };
}

module.exports = { fakeGoogle, fakeDb, place };
