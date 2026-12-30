// The guide's restaurants: the list in data/restaurants.json, plus what Jerberto has entered.
//   guide/{id}: a restaurant's details as last saved on the editing page
//   photos/{id}: { jpeg }
//   suggestions/{id}: { name, area, note, date }, sent by visitors
//   reviews/{Google place ID}: ratings from the earlier, Google-based site. Those get matchedTo
//     once Jerberto has said which restaurant they belong to. Its oldest videos are in
//     videos/{any id}: { place_id, video_url }.
// One server runs at a time, so what it has read from guide/ stays valid until it saves something.

const MAX_SUGGESTIONS = 300;
const MAX_CACHED_PHOTOS = 200;

function createGuide({ db, restaurants }) {
  const base = new Map(restaurants.map((place) => [place.id, place]));
  const photos = new Map();
  let saved = null;

  async function savedPlaces() {
    saved ??= db.collection("guide").get().then(({ docs }) => new Map(docs.map((doc) => [doc.id, doc.data()])));
    try {
      return await saved;
    } catch (err) {
      saved = null; // try again next time
      throw err;
    }
  }

  function merge(id, own = {}) {
    return { jerbertoRating: null, videoUrl: null, photo: null, photoFrom: null, hidden: false, ...base.get(id), ...own, id };
  }

  async function get(id) {
    const own = (await savedPlaces()).get(id);
    return own || base.has(id) ? merge(id, own) : null;
  }

  async function update(id, changes, alsoIn = () => {}) {
    const places = await savedPlaces();
    const batch = db.batch();
    batch.set(db.collection("guide").doc(id), changes, { merge: true });
    alsoIn(batch);
    await batch.commit();
    places.set(id, { ...places.get(id), ...changes });
    return get(id);
  }

  return {
    get,

    async list({ withHidden = false } = {}) {
      const own = await savedPlaces();
      const ids = new Set([...base.keys(), ...own.keys()]);
      return [...ids].map((id) => merge(id, own.get(id))).filter((place) => place.name && (withHidden || !place.hidden));
    },

    // oldReview and suggestion are the ones this restaurant settles, if any.
    save(id, place, { oldReview, suggestion } = {}) {
      return update(id, place, (batch) => {
        if (oldReview) batch.set(db.collection("reviews").doc(oldReview), { matchedTo: id }, { merge: true });
        if (suggestion) batch.delete(db.collection("suggestions").doc(suggestion));
      });
    },

    // photoFrom is "own", or the YouTube video the picture was taken from.
    async savePhoto(id, jpeg, photoFrom) {
      const photo = Date.now(); // part of the picture's address, so browsers fetch a new one
      const place = await update(id, { photo, photoFrom }, (batch) => batch.set(db.collection("photos").doc(id), { jpeg }));
      photos.delete(id);
      return place;
    },

    async removePhoto(id) {
      const place = await update(id, { photo: null, photoFrom: null }, (batch) => batch.delete(db.collection("photos").doc(id)));
      photos.delete(id);
      return place;
    },

    async photo(id) {
      if (!photos.has(id)) {
        const doc = await db.collection("photos").doc(id).get();
        if (!doc.exists) return null;
        if (photos.size >= MAX_CACHED_PHOTOS) photos.delete(photos.keys().next().value);
        photos.set(id, Buffer.from(doc.data().jpeg));
      }
      return photos.get(id);
    },

    async unmatchedReviews() {
      const [docs, oldVideos] = await Promise.all([db.collection("reviews").get(), db.collection("videos").get()]);
      const byId = new Map();
      for (const doc of oldVideos.docs) {
        const { place_id, video_url } = doc.data();
        if (place_id) byId.set(place_id, { id: place_id, name: null, jerbertoRating: null, videoUrl: video_url || null });
      }
      for (const doc of docs.docs) {
        const { jerbertoRating = null, videoUrl = byId.get(doc.id)?.videoUrl ?? null, name = null, matchedTo } = doc.data();
        if (matchedTo) byId.delete(doc.id);
        else byId.set(doc.id, { id: doc.id, name, jerbertoRating, videoUrl });
      }
      return [...byId.values()]
        .filter(({ jerbertoRating, videoUrl }) => jerbertoRating !== null || videoUrl)
        .sort((a, b) => (b.jerbertoRating ?? -1) - (a.jerbertoRating ?? -1));
    },

    async suggestions() {
      const { docs } = await db.collection("suggestions").get();
      return docs.map((doc) => ({ ...doc.data(), id: doc.id })).sort((a, b) => a.date.localeCompare(b.date));
    },

    // Returns false when too many are waiting.
    async suggest(suggestion) {
      const waiting = await db.collection("suggestions").count().get();
      if (waiting.data().count >= MAX_SUGGESTIONS) return false;
      await db.collection("suggestions").doc().set({ ...suggestion, date: new Date().toISOString().slice(0, 10) });
      return true;
    },

    async dismissSuggestion(id) {
      await db.collection("suggestions").doc(id).delete();
    },
  };
}

module.exports = { createGuide };
