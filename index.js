const admin = require("firebase-admin");
const { createApp } = require("./app");
const { createGooglePlaces } = require("./googlePlaces");
const { createReviews } = require("./reviews");
const { createSearchTiles } = require("./searchTiles");

function requireEnv(name) {
  if (!process.env[name]) throw new Error(`Missing ${name}`);
  return process.env[name];
}

const google = createGooglePlaces({ apiKey: requireEnv("GOOGLE_API_KEY") });

admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(requireEnv("FIREBASE_SERVICE_ACCOUNT"))),
});
const db = admin.firestore();
const tiles = createSearchTiles({ google, db });

const app = createApp({
  google,
  tiles,
  reviews: createReviews(db),
  mapsBrowserKey: process.env.GOOGLE_MAPS_BROWSER_KEY,
  adminToken: process.env.ADMIN_TOKEN,
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
  // Prepare the search areas now so the first visitor doesn't wait for them.
  tiles.get().catch((err) => console.error("Could not prepare search areas:", err.message));
});
