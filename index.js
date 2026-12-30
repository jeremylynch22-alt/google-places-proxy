const admin = require("firebase-admin");
const { createApp } = require("./app");
const restaurants = require("./data/restaurants.json");
const { createGuide } = require("./guide");

if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT");
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });

const app = createApp({
  guide: createGuide({ db: admin.firestore(), restaurants }),
  adminToken: process.env.ADMIN_TOKEN,
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));
