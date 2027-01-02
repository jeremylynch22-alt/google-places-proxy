// The pages search engines read: the home page with its first restaurants filled in, a page for
// each city, and a page for each restaurant Jerberto has reviewed. Restaurants without a review
// get no page of their own, because Google treats lots of near-empty pages as spam.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { drawingFor, isReviewed, orderDetails, simplify } = require("./public/shared");

const SITE = "https://jerbertos.com";
const HOME = fs.readFileSync(path.join(__dirname, "pages/home.html"), "utf8");
// The menu at the top. The pages in public/ hold the same one, and a test compares them.
const MENU = `<details class="menu">
      <summary aria-label="Menu"></summary>
      <nav aria-label="Menu">
        <a href="/">Restaurants</a>
        <a href="/#cities">Restaurants by city</a>
        <a href="/#suggest">Suggest a restaurant</a>
        <a href="/kitchen.html">Jerberto’s kitchen</a>
        <a href="/ratings.html">How ratings work</a>
        <a href="/money.html">How we make money</a>
        <a href="/terms.html">Terms</a>
        <a href="/privacy.html">Privacy</a>
        <span><a href="https://www.instagram.com/sdjerbertos/">Instagram</a> <a href="https://www.youtube.com/@sdjerbertos">YouTube</a></span>
      </nav>
    </details>`;
const MENU_SIZE = 9; // as in public/script.js
const MIN_CITY_SIZE = 5; // smaller cities get a page once Jerberto has reviewed a place there
const NEARBY = 6;

// What people call the parts of San Diego, by ZIP code.
const NEIGHBORHOODS = {
  92037: "La Jolla", 92101: "Downtown and Little Italy", 92102: "Golden Hill and South Park", 92103: "Hillcrest and Mission Hills",
  92104: "North Park", 92105: "City Heights", 92106: "Point Loma", 92107: "Ocean Beach", 92108: "Mission Valley",
  92109: "Pacific Beach and Mission Beach", 92110: "Old Town and Morena", 92111: "Linda Vista and Clairemont Mesa",
  92113: "Barrio Logan and Logan Heights", 92114: "Encanto and Skyline", 92115: "College Area", 92116: "Normal Heights and Kensington",
  92117: "Clairemont", 92119: "San Carlos", 92120: "Allied Gardens and Del Cerro", 92121: "Sorrento Valley", 92122: "University City",
  92123: "Kearny Mesa and Serra Mesa", 92124: "Tierrasanta", 92126: "Mira Mesa", 92127: "4S Ranch and west Rancho Bernardo",
  92128: "Rancho Bernardo and Carmel Mountain Ranch", 92129: "Rancho Peñasquitos", 92130: "Carmel Valley", 92131: "Scripps Ranch",
  92139: "Paradise Hills", 92154: "Otay Mesa and Nestor", 92173: "San Ysidro",
};

const escape = (text) => String(text).replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);
const slug = (text) => simplify(text).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const byName = (a, b) => a.name.localeCompare(b.name);
const byRating = (a, b) => (b.jerbertoRating ?? -1) - (a.jerbertoRating ?? -1) || byName(a, b);

function whereabouts({ address }) {
  const [, city = null, zip = null] = /(?:^|,)\s*([^,]+), CA (\d{5})$/.exec(address || "") || [];
  return { city, zip };
}

// The end stays the same when Jerberto corrects a name, so old links keep working.
const idHash = (id) => crypto.createHash("sha256").update(id).digest("hex").slice(0, 8);

function pagePath(place) {
  if (!isReviewed(place)) return null;
  const { city } = whereabouts(place);
  return `/restaurants/${slug(`${place.name} ${city || ""}`)}-${idHash(place.id)}`;
}

// Cities with a page, the ones with the most restaurants first.
function citiesOf(places) {
  const cities = new Map();
  for (const place of places) {
    const { city } = whereabouts(place);
    if (!city) continue;
    const id = slug(city);
    if (!cities.has(id)) cities.set(id, { name: city, path: `/mexican-food/${id}`, places: [] });
    cities.get(id).places.push(place);
  }
  return new Map([...cities]
    .filter(([, { places: inCity }]) => inCity.length >= MIN_CITY_SIZE || inCity.some(isReviewed))
    .sort(([, a], [, b]) => b.places.length - a.places.length || byName(a, b)));
}

// In a script tag, "<" could end the script early.
const jsonLd = (data) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...data }).replaceAll("<", "\\u003c")}</script>`;

function head({ title, description, url, image = "/images/share.png", data }) {
  return `<title>${escape(title)}</title>
  <meta name="description" content="${escape(description)}" />
  <link rel="canonical" href="${escape(SITE + url)}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="Jerberto’s" />
  <meta property="og:title" content="${escape(title)}" />
  <meta property="og:description" content="${escape(description)}" />
  <meta property="og:url" content="${escape(SITE + url)}" />
  <meta property="og:image" content="${escape(SITE + image)}" />
  <meta name="twitter:card" content="summary_large_image" />
  ${data.map(jsonLd).join("\n  ")}`;
}

// directions.js uses the data on phones.
function mapsLink({ name, address, lat, lng }, words = "Google Maps") {
  const query = new URLSearchParams({ api: 1, query: `${name}, ${address || "San Diego County"}` });
  return `<a class="maps-link" target="_blank" rel="noopener" href="${escape(`https://www.google.com/maps/search/?${query}`)}" aria-label="${escape(name)} on Google Maps" data-name="${escape(name)}" data-address="${escape(address || "")}" data-lat="${lat ?? ""}" data-lng="${lng ?? ""}">${words}</a>`;
}

const photo = (place, loading = "lazy") => place.photo
  ? `<img class="photo" src="${escape(place.photo)}" alt="${escape(`Photo from ${place.name}`)}" loading="${loading}" />`
  : `<img class="photo drawing" src="${drawingFor(place)}" alt="" loading="${loading}" />`;

const score = ({ jerbertoRating }) => jerbertoRating === null ? ""
  : `<div class="score" role="img" aria-label="Jerberto's Rating: ${jerbertoRating} out of 5">${jerbertoRating.toFixed(1)}</div>`;

function order(place) {
  const details = orderDetails(place).map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`);
  return details.length ? `<dl class="order">${details.join("")}</dl>` : "";
}

// Looks like the cards script.js makes.
const card = (place) => `<article class="card">${photo(place)}<div class="card-body">
  <div class="card-top"><div><h3><a href="${place.page}">${escape(place.name)}</a></h3><p>${escape(place.address || place.region)}</p></div>${score(place)}</div>${order(place)}
  <div class="card-bottom">${mapsLink(place, "See it on Google Maps")}</div></div></article>`;

const row = (place) => {
  const name = escape(place.name);
  return `<li><div><h3>${place.page ? `<a href="${place.page}">${name}</a>` : name}</h3><p>${escape(place.address || place.region)}</p></div>${mapsLink(place)}</li>`;
};
const rows = (places) => `<ul class="plain-list">${places.map(row).join("\n")}</ul>`;

function cityLinks(cities, heading) {
  if (!cities.length) return "";
  const links = cities.map(({ name, path: url, places }) => `<li><a href="${url}">${escape(name)} (${places.length})</a></li>`);
  return `<nav class="city-links" id="cities" aria-label="Cities"><h2>${heading}</h2><ul>${links.join("\n")}</ul></nav>`;
}

function homePage(places) {
  const reviewed = places.filter(isReviewed).sort(byRating);
  const fill = {
    head: head({
      title: "San Diego Mexican Food Reviews and Map | Jerberto’s",
      description: `San Diego taco shops and Mexican restaurants, eaten at and rated by Jerberto.${places.length ? ` Search ${places.length.toLocaleString("en-US")} spots across the county by name, city or map.` : ""}`,
      url: "/",
      data: [{
        "@type": "WebSite", name: "Jerberto’s", alternateName: ["Jerbertos", "jerbertos.com"], url: `${SITE}/`,
        publisher: {
          "@type": "Organization", name: "Jerberto’s", url: `${SITE}/`, logo: `${SITE}/images/icon.png`,
          sameAs: ["https://www.instagram.com/sdjerbertos/", "https://www.youtube.com/@sdjerbertos"],
        },
      }],
    }),
    menu: MENU,
    reviewed: reviewed.slice(0, MENU_SIZE).map(card).join("\n"),
    cities: cityLinks([...citiesOf(places).values()], "Mexican food by city"),
  };
  const html = HOME.replace(/<!-- (head|menu|reviewed|cities) -->/g, (_, part) => fill[part]);
  return reviewed.length ? html : html.replace('<section id="reviewedSection">', '<section id="reviewedSection" hidden>');
}

// crumbs: [name, path] of the pages above this one.
function page({ crumbs, name, content, data = [], ...details }) {
  const trail = [...crumbs, [name, details.url]];
  const breadcrumbs = {
    "@type": "BreadcrumbList",
    itemListElement: trail.map(([label, url], i) => ({ "@type": "ListItem", position: i + 1, name: label, item: SITE + url })),
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  ${head({ ...details, data: [breadcrumbs, ...data] })}
  <meta name="theme-color" content="#C93D1B" />
  <link rel="icon" href="/images/icon.png" />
  <link rel="apple-touch-icon" href="/images/icon.png" />
  <link rel="preload" href="/fonts/passion-one-latin-700-normal.woff2" as="font" type="font/woff2" crossorigin />
  <link rel="stylesheet" href="/styles.css" />
  <link rel="stylesheet" href="/legal.css" />
  <script src="/count.js" defer></script>
  <script src="/menu.js" defer></script>
  <script src="/directions.js" defer></script>
</head>
<body>
  <header class="hero legal-hero">
    <a class="legal-logo" href="/">
      <img class="legal-mark" src="/images/logo-mark.webp" alt="" width="462" height="477" />
      <img src="/images/logo-wordmark.webp" alt="Jerberto’s home" width="1524" height="346" />
    </a>
    ${MENU}
  </header>
  <div class="awning" aria-hidden="true"></div>

  <main class="page">
    <nav class="breadcrumbs" aria-label="Breadcrumbs">${crumbs.map(([label, url]) => `<a href="${url}">${escape(label)}</a>`).join(" › ")}</nav>
    ${content}
  </main>

  <footer>
    <p>Restaurant list from <a href="/terms.html#credits">Overture Maps Foundation and County of San Diego permits</a>, edited by Jerberto.</p>
    <nav aria-label="Social media"><a href="https://www.instagram.com/sdjerbertos/">Instagram</a> <a href="https://www.youtube.com/@sdjerbertos">YouTube</a></nav>
    <nav aria-label="Site"><a href="/">All restaurants</a> <a href="/kitchen.html">Jerberto’s kitchen</a> <a href="/ratings.html">How ratings work</a> <a href="/terms.html">Terms</a> <a href="/privacy.html">Privacy</a> <a href="/money.html">How we make money</a></nav>
  </footer>
</body>
</html>
`;
}

// San Diego is too long for one list.
function byNeighborhood(places) {
  const groups = new Map();
  for (const place of places) {
    const name = NEIGHBORHOODS[whereabouts(place).zip] || "Elsewhere in San Diego";
    groups.set(name, [...(groups.get(name) || []), place]);
  }
  const sorted = [...groups].sort(([a], [b]) => a.localeCompare(b));
  const links = sorted.map(([name, group]) => `<li><a href="#${slug(name)}">${name} (${group.length})</a></li>`);
  return `<nav class="city-links" aria-label="Neighborhoods"><h2>Pick a neighborhood</h2><ul>${links.join("\n")}</ul><p>Grouped by ZIP code, so places near an edge may be one neighborhood over.</p></nav>
    ${sorted.map(([name, group]) => `<h2 id="${slug(name)}">${name}</h2>\n${rows(group)}`).join("\n")}`;
}

function cityPage(places, id) {
  const cities = citiesOf(places);
  const city = cities.get(id);
  if (!city) return null;
  const { name, places: inCity } = city;
  const reviewed = inCity.filter(isReviewed).sort(byRating);
  const others = inCity.filter((place) => !isReviewed(place)).sort(byName);
  const count = `${inCity.length} Mexican ${inCity.length === 1 ? "restaurant" : "restaurants and taco shops"}`;
  const progress = reviewed.length
    ? `Jerberto has rated ${reviewed.length} of them so far.`
    : "Jerberto hasn’t rated any of them yet.";
  return page({
    url: city.path,
    crumbs: [["Jerberto’s", "/"]],
    name,
    title: `Mexican Restaurants in ${name}, CA | Jerberto’s`,
    description: `${count} in ${name}, with addresses, map links and Jerberto’s own ratings. ${progress}`,
    content: `<h1>Mexican restaurants in ${escape(name)}</h1>
    <p class="lead">${count} in ${escape(name)}, California. ${progress} <a href="/?q=${escape(encodeURIComponent(name))}">Search them or see them on the map</a>.</p>
    ${reviewed.length ? `<h2>Rated by Jerberto</h2>\n<div class="cards">${reviewed.map(card).join("\n")}</div>` : ""}
    ${!others.length ? "" : id === "san-diego" ? byNeighborhood(others) : `<h2>Still to try</h2>\n${rows(others)}`}
    <p class="lead">Know a place we’re missing? <a href="/#suggest">Tell Jerberto</a>.</p>
    ${cityLinks([...cities.values()].filter((other) => other !== city), "Other cities")}`,
  });
}

// Kilometers, good enough for sorting within the county.
function distance(a, b) {
  return Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 93);
}

// Returns { html }, { moved: path } if the restaurant's name has changed since, or null.
function restaurantPage(places, slugAndHash, { canRate }) {
  const place = places.find((candidate) => candidate.page && slugAndHash.endsWith(`-${idHash(candidate.id)}`));
  if (!place) return null;
  if (place.page !== `/restaurants/${slugAndHash}`) return { moved: place.page };
  const { name, address, jerbertoRating, videoUrl, writtenReview, visitorRating, lat, lng } = place;
  const { city, zip } = whereabouts(place);
  const inCity = citiesOf(places).get(slug(city || ""));
  const nearby = lat === null ? [] : places
    .filter((other) => other !== place && other.lat !== null)
    .sort((a, b) => distance(a, place) - distance(b, place))
    .slice(0, NEARBY);
  const rated = jerbertoRating === null ? "" : `Jerberto gives it ${jerbertoRating.toFixed(1)} out of 5. `;
  const kind = writtenReview || videoUrl ? "Review" : "Rating";
  const summary = writtenReview ? writtenReview.replace(/\s+/g, " ") : `See the address, map${videoUrl ? ", video review" : ""} and more Mexican food nearby.`;
  const description = `${name}${city ? ` in ${city}` : ""}. ${rated}${summary}`;
  const visitors = visitorRating && `${visitorRating.average.toFixed(1)} out of 5 from ${visitorRating.count} ${visitorRating.count === 1 ? "visitor" : "visitors"}`;
  const html = page({
    url: place.page,
    crumbs: [["Jerberto’s", "/"], ...(inCity ? [[inCity.name, inCity.path]] : [])],
    name,
    title: `${name}${city ? `, ${city}` : ""}: Jerberto’s ${kind}`,
    description: description.length > 160 ? `${description.slice(0, 157).replace(/\s+\S*$/, "")}...` : description,
    ...(place.photo && { image: place.photo }),
    data: [{
      "@type": "Restaurant", name, url: SITE + place.page, servesCuisine: "Mexican",
      ...(city && {
        address: {
          "@type": "PostalAddress", streetAddress: address.slice(0, address.lastIndexOf(`, ${city}, CA`)),
          addressLocality: city, addressRegion: "CA", postalCode: zip, addressCountry: "US",
        },
      }),
      ...(lat !== null && { geo: { "@type": "GeoCoordinates", latitude: lat, longitude: lng } }),
      ...(place.photo && { image: SITE + place.photo }),
      // Google only accepts visitors' ratings here, not an editor's, so Jerberto's Rating stays out.
      ...(visitorRating && {
        aggregateRating: { "@type": "AggregateRating", ratingValue: visitorRating.average, ratingCount: visitorRating.count, bestRating: 5, worstRating: 0 },
      }),
    }],
    content: `<article class="review-page">
      ${photo(place, "eager")}
      <div>
        <h1>${escape(name)}</h1>
        <p>${escape(address || place.region)}</p>
        ${jerbertoRating === null ? "" : `<div class="rating">${score(place)}<span>Jerberto’s Rating, out of 5</span></div>`}
        ${order(place)}
        ${writtenReview ? `<h2>Jerberto’s review</h2>\n<p class="written-review">${escape(writtenReview)}</p>` : ""}
        ${videoUrl ? `<p><a class="watch" target="_blank" rel="noopener" href="${escape(videoUrl)}">Watch review</a></p>` : ""}
        <p>${visitors ? `Visitors: ${visitors}. ` : ""}Been here? <a href="/?q=${escape(encodeURIComponent(name))}">Find it on the list</a> to ${canRate ? "rate it or " : ""}add a photo.</p>
        <p>${mapsLink(place, "See it on Google Maps")}</p>
      </div>
    </article>
    ${nearby.length ? `<h2>More Mexican food nearby</h2>\n${rows(nearby)}` : ""}`,
  });
  return { html };
}

// Every page made here.
function pagePaths(places) {
  return ["/", ...[...citiesOf(places).values()].map((city) => city.path), ...places.flatMap(({ page: url }) => url || [])];
}

function sitemap(places) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pagePaths(places).map((url) => `<url><loc>${SITE}${url}</loc></url>`).join("\n")}
</urlset>
`;
}

module.exports = { SITE, cityPage, homePage, pagePath, pagePaths, restaurantPage, sitemap };
