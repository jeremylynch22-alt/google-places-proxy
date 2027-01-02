const admin = require("firebase-admin");
const { createAccounts } = require("./accounts");
const { createApp } = require("./app");
const restaurants = require("./data/restaurants.json");
const { createGuide } = require("./guide");
const { createVisits } = require("./visits");

if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT");
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });

// Opens /api/summary, which only has totals, for the weekly summary Jerberto gets. This is the SHA-256
// hash of a long random key, so it doesn't give the key away. To shut the summary out, set it to null.
const SUMMARY_KEY_HASH = "cbf6a7d7a6c043d0742248a1a67abfb3cf87ce46d5e43a46d84d05cf88f33583";

const db = admin.firestore();
const guide = createGuide({ db, restaurants });
const visits = createVisits({ db });
const apiKey = process.env.FIREBASE_WEB_API_KEY;
const app = createApp({
  guide,
  visits,
  accounts: apiKey ? createAccounts({ auth: admin.auth(), db, guide, apiKey }) : null,
  adminToken: process.env.ADMIN_TOKEN,
  summaryKeyHash: SUMMARY_KEY_HASH,
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));

// Render sends this before it stops the server.
process.on("SIGTERM", async () => {
  await visits.save().catch((err) => console.error("The last visits could not be saved:", err));
  process.exit();
});
