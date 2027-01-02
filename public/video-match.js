// Which restaurant a video is about, going by its title. Used by the server, and by Jerberto's phone page
// to suggest a title that is sure to work.

// In the browser, shared.js has already defined these.
const shared = typeof module === "undefined" ? { orderDetails, simplify } : require("./shared");

const MAX_TITLE = 100; // YouTube's limit
const MAX_CAPTION = 2200; // Instagram's limit

const SHORT_WORDS = {
  avenue: "ave", boulevard: "blvd", drive: "dr", highway: "hwy", lane: "ln", parkway: "pkwy", place: "pl", road: "rd",
  street: "st", north: "n", south: "s", east: "e", west: "w",
};

// "Roberto’s Taco Shop, Main Street" as " robertos taco shop main st ". With the spaces around it,
// looking for " taco " finds only whole words.
function titleWords(text) {
  const words = shared.simplify(text).replace(/&/g, " and ").match(/[\p{L}\d]+/gu) || [];
  return ` ${words.map((word) => (Object.hasOwn(SHORT_WORDS, word) ? SHORT_WORDS[word] : word)).join(" ")} `;
}

// "421 W Main St Ste 5, San Diego, CA 92101" as its parts.
function addressParts(address) {
  const city = /(?:^|,)\s*([^,]+),\s*CA\b/.exec(address)?.[1] ?? null;
  const line = address.split(",").map((part) => part.trim()).find((part) => /^\d/.test(part));
  const building = line?.replace(/\s+(?:(?:ste|suite|unit|bldg|building|apt|space|spc|fl)\b|#).*$/i, "") ?? null;
  return { city, building, street: building?.replace(/^\S+\s+(?:[NSEW]\.?\s+)?/i, "") || null };
}

// The restaurants the title may be about, and whether it is clear enough to trust without asking.
// It is clear if the title says where the restaurant is, and has its name at the start or just before that.
function matchVideo(title, places) {
  const words = titleWords(title);
  const named = places.map((place) => ({ place, name: titleWords(place.name) })).filter(({ name }) => name.trim() && words.includes(name));
  // "Los Tacos" is also in "Los Tacos Locos", but then it isn't meant.
  const meant = named.filter(({ name }) => !named.some((other) => other.name !== name && other.name.includes(name)));
  // "Roberto's Taco Shop, Bernardo Center Dr" is the one listed as "Roberto's Taco Shop Rancho Bernardo".
  for (const place of places) {
    const short = meant.find(({ name }) => titleWords(place.name) !== name && titleWords(place.name).startsWith(name));
    const { street } = addressParts(place.address);
    if (short && street && words.includes(titleWords(street)) && !meant.some((other) => other.place === place)) meant.push({ place, name: short.name });
  }
  if (!meant.length) return { places: [], clear: false };

  const located = meant.map(({ place, name }) => {
    const at = words.indexOf(name);
    const rest = `${words.slice(0, at)} | ${words.slice(at + name.length - 1)}`; // a name can have a city in it
    const { building, street, city } = addressParts(place.address);
    const says = (part) => Boolean(part) && rest.includes(titleWords(part));
    const level = says(building) ? 3 : says(street) ? 2 : says(city) ? 1 : 0;
    const isNext = [building, street, city].some((part) => part && words.includes(name + titleWords(part).trimStart()));
    return { place, level, sure: level > 0 && (at === 0 || isNext) };
  });
  const best = Math.max(...located.map(({ level }) => level));
  const found = located.filter(({ level }) => level === best);
  const names = new Set(meant.map(({ name }) => name));
  return { places: found.map(({ place }) => place), clear: found.length === 1 && found[0].sure && names.size === 1 };
}

// The shortest title that the site can match, or null if the list has the same place twice.
function videoTitle(place, places) {
  const { building, street, city } = addressParts(place.address);
  for (const where of [[city], [street, city], [building, city]]) {
    if (!where.every(Boolean)) continue;
    const title = `${place.name}, ${where.join(", ")}`;
    const match = matchVideo(title, places);
    if (title.length > MAX_TITLE || !match.clear || match.places[0].id !== place.id) continue;
    const full = `${title} | Carne asada burrito review`;
    return full.length > MAX_TITLE ? title : full;
  }
  return null;
}

// For the description on YouTube, and the post on Instagram and Facebook.
function videoCaption(place) {
  const { name, address, jerbertoRating, writtenReview, page } = place;
  const facts = [
    address ? `${name}, ${address}` : name,
    ...(jerbertoRating === null ? [] : [`Jerberto’s Rating: ${jerbertoRating.toFixed(1)} out of 5`]),
    ...shared.orderDetails(place).map(([label, value]) => `${label}: ${value}`),
  ].join("\n");
  const ending = `More San Diego Mexican food reviews: https://jerbertos.com${page || ""}\n\n#mexicanfood #sandiegofood`;
  const caption = [facts, writtenReview, ending].filter(Boolean).join("\n\n");
  return caption.length > MAX_CAPTION ? `${facts}\n\n${ending}` : caption;
}

if (typeof module !== "undefined") module.exports = { addressParts, matchVideo, videoCaption, videoTitle };
