// Used by the page in the browser and by pages.js on the server.

// Drawings (images/dishes) for places without a photo. The first rule that fits the name counts.
const DRAWINGS = [
  [/marisco|seafood|fish|oyster|ceviche|shrimp|coastal/, ["seafood"]],
  [/birri|menud|pozole/, ["birria"]],
  [/torta/, ["torta"]],
  [/tamal/, ["tamal"]],
  [/burrito|burro/, ["burrito"]],
  [/taco|taqu/, ["taco", "rolled-tacos"]],
  [/bakery|panaderia|cafe|coffee/, ["concha"]],
  [/cantina|tequila|agave|cocktail|\bbar\b/, ["margarita"]],
  [/grill|carnitas|asad/, ["grill"]],
  [/^/, ["storefront", "molcajete", "burrito", "taco", "rolled-tacos", "tamal"]],
];

// Ignores accents, apostrophes and capitals, so "jose" finds "José's".
function simplify(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase();
}

// Always the same drawing for the same place.
function drawingFor(place) {
  const number = [...place.id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
  const [, choices] = DRAWINGS.find(([names]) => names.test(simplify(place.name)));
  return `/images/dishes/${choices[number % choices.length]}.svg`;
}

function isReviewed(place) {
  return place.jerbertoRating !== null || Boolean(place.videoUrl || place.writtenReview)
    || (place.burritoScore ?? place.rolledTacoScore ?? null) !== null;
}

// What to show about the order Jerberto has everywhere, as [label, value] pairs.
function orderDetails({ burritoScore = null, rolledTacoScore = null, orderPrice = null }) {
  return [
    ["Carne asada burrito", burritoScore?.toFixed(1)],
    ["Rolled beef tacos", rolledTacoScore?.toFixed(1)],
    ["Price for both", orderPrice && `$${orderPrice.toFixed(2)}`],
  ].filter(([, value]) => value);
}

if (typeof module !== "undefined") module.exports = { drawingFor, isReviewed, orderDetails, simplify };
