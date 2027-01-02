// The guide's restaurants: the list in data/restaurants.json, plus what Jerberto has entered.
//   guide/{id}: a restaurant's details as last saved on the editing page
//     burritoScore, rolledTacoScore and orderPrice are about the order Jerberto has everywhere: a
//     carne asada burrito with cheese and 3 rolled beef tacos. The price is for both, in dollars.
//     Also visitorCount and visitorTenths: how many visitors rated it, and the sum of their ratings
//     times 10. A whole number, so adding and removing ratings never makes it drift.
//     Each visitor's own ratings are in users/, see accounts.js.
//   photos/{id}: { jpeg }, and for a visitor's photo the date they sent it and agreed to the terms
//   suggestions/{id}: { name, area, note, date }, sent by visitors. With placeId if it is about a
//     restaurant in the guide, and photo: true if there is a picture in:
//   suggestionPhotos/{same id}: { jpeg, date }, deleted once Jerberto has approved or dismissed it
//   reviews/{Google place ID}: ratings from the earlier, Google-based site. Those get matchedTo
//     once Jerberto has said which restaurant they belong to. Its oldest videos are in
//     videos/{any id}: { place_id, video_url }.
// One server runs at a time, so what it has read from guide/ stays valid until it saves something.

const MAX_SUGGESTIONS = 300;
const MAX_WAITING_PHOTOS = 50; // up to 30 MB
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

  function deleteSuggestion(batch, id) {
    batch.delete(db.collection("suggestions").doc(id));
    batch.delete(db.collection("suggestionPhotos").doc(id));
  }

  return {
    get,

    async list({ withHidden = false } = {}) {
      const own = await savedPlaces();
      const ids = new Set([...base.keys(), ...own.keys()]);
      return [...ids].map((id) => merge(id, own.get(id))).filter((place) => place.name && (withHidden || !place.hidden));
    },

    // oldReview and suggestion are the ones this restaurant settles, if any.
    // photo is the suggestion's, if Jerberto approved it.
    async save(id, place, { oldReview, suggestion, photo } = {}) {
      const changes = photo ? { ...place, photo: Date.now(), photoFrom: "visitor" } : place;
      const saved = await update(id, changes, (batch) => {
        if (oldReview) batch.set(db.collection("reviews").doc(oldReview), { matchedTo: id }, { merge: true });
        if (suggestion) deleteSuggestion(batch, suggestion);
        if (photo) batch.set(db.collection("photos").doc(id), photo);
      });
      if (photo) photos.delete(id);
      return saved;
    },

    // photoFrom is "own", "visitor", or the YouTube video the picture was taken from.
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

    // A visitor's rating, from 0 to 5 in steps of 0.1. null takes it back.
    async rate(uid, id, rating) {
      const places = await savedPlaces();
      const userDoc = db.collection("users").doc(uid);
      const placeDoc = db.collection("guide").doc(id);
      const add = (totals = {}, change) => ({
        visitorCount: (totals.visitorCount || 0) + change.count,
        visitorTenths: (totals.visitorTenths || 0) + change.tenths,
      });
      const change = await db.runTransaction(async (transaction) => {
        const [user, place] = await transaction.getAll(userDoc, placeDoc);
        if (!user.exists) return { count: 0, tenths: 0 }; // the account was just deleted
        const { [id]: before = null, ...ratings } = user.data().ratings;
        const difference = {
          count: (rating !== null) - (before !== null),
          tenths: Math.round((rating ?? 0) * 10) - Math.round((before ?? 0) * 10),
        };
        transaction.update(userDoc, { ratings: rating === null ? ratings : { ...ratings, [id]: rating } });
        transaction.set(placeDoc, add(place.data(), difference), { merge: true });
        return difference;
      });
      places.set(id, { ...places.get(id), ...add(places.get(id), change) });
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

    // How many are waiting for Jerberto. A suggestion with a photo counts as a photo.
    async waiting() {
      const all = await this.suggestions();
      const photos = all.filter(({ photo }) => photo).length;
      return { photos, suggestions: all.length - photos };
    },

    async suggestedPhoto(id) {
      const doc = await db.collection("suggestionPhotos").doc(id).get();
      if (!doc.exists) return null;
      const { jpeg, date } = doc.data();
      return { jpeg: Buffer.from(jpeg), date };
    },

    // Returns false when too many are waiting.
    async suggest(suggestion, jpeg) {
      const isFull = async (name, max) => (await db.collection(name).count().get()).data().count >= max;
      if (await isFull("suggestions", MAX_SUGGESTIONS)) return false;
      if (jpeg && (await isFull("suggestionPhotos", MAX_WAITING_PHOTOS))) return false;
      const date = new Date().toISOString().slice(0, 10);
      const doc = db.collection("suggestions").doc();
      const batch = db.batch();
      batch.set(doc, { ...suggestion, ...(jpeg && { photo: true }), date });
      if (jpeg) batch.set(db.collection("suggestionPhotos").doc(doc.id), { jpeg, date });
      await batch.commit();
      return true;
    },

    async dismissSuggestion(id) {
      const batch = db.batch();
      deleteSuggestion(batch, id);
      await batch.commit();
    },
  };
}

module.exports = { createGuide };
