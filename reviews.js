// Jerberto's own ratings and videos, keyed by Google place ID.
//   reviews/{placeId}: { jerbertoRating, videoUrl, name, region }, all entered by Jerberto
// The earlier version of the app kept videos in videos/{any id}: { place_id, video_url }.
// Those still show, unless reviews/{placeId} has its own videoUrl.

function createReviews(db) {
  return {
    async forPlaces(placeIds) {
      const result = {};
      if (!placeIds.length) return result;

      const [docs, oldVideos] = await Promise.all([
        db.getAll(...placeIds.map((id) => db.collection("reviews").doc(id))),
        db.collection("videos").where("place_id", "in", placeIds).get(),
      ]);

      for (const doc of oldVideos.docs) {
        const { place_id, video_url } = doc.data();
        result[place_id] = { jerbertoRating: null, videoUrl: video_url || null };
      }
      for (const doc of docs) {
        if (!doc.exists) continue;
        const { jerbertoRating = null, videoUrl } = doc.data();
        result[doc.id] = {
          jerbertoRating,
          videoUrl: videoUrl === undefined ? result[doc.id]?.videoUrl || null : videoUrl,
        };
      }
      return result;
    },

    // Every reviewed place, best rating first. Places with only a video come last.
    async list() {
      const [docs, oldVideos] = await Promise.all([db.collection("reviews").get(), db.collection("videos").get()]);
      const byId = {};
      for (const doc of oldVideos.docs) {
        const { place_id, video_url } = doc.data();
        if (place_id) byId[place_id] = { id: place_id, name: null, region: null, jerbertoRating: null, videoUrl: video_url || null };
      }
      for (const doc of docs.docs) {
        const { jerbertoRating = null, videoUrl, name = null, region = null } = doc.data();
        byId[doc.id] = {
          id: doc.id,
          name,
          region,
          jerbertoRating,
          videoUrl: videoUrl === undefined ? byId[doc.id]?.videoUrl || null : videoUrl,
        };
      }
      return Object.values(byId)
        .filter(({ jerbertoRating, videoUrl }) => jerbertoRating !== null || videoUrl)
        .sort((a, b) => (b.jerbertoRating ?? -1) - (a.jerbertoRating ?? -1) || a.id.localeCompare(b.id));
    },

    async save(placeId, review) {
      await db.collection("reviews").doc(placeId).set(review, { merge: true });
    },
  };
}

module.exports = { createReviews };
