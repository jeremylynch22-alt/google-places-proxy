// Jerberto's own ratings and videos, keyed by Google place ID.
//   reviews/{placeId}: { jerbertoRating, videoUrl }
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

    async save(placeId, { jerbertoRating, videoUrl }) {
      await db.collection("reviews").doc(placeId).set({ jerbertoRating, videoUrl }, { merge: true });
    },
  };
}

module.exports = { createReviews };
