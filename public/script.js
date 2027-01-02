// The whole list is loaded once. Filters, search and the map reuse it.
// The server puts the first cards in the page (see pages.js). This replaces them once the list is in.
// edit.js adds the editing tools at /?edit=1. shared.js has the functions the server uses too.

const $ = (id) => document.getElementById(id);
const MENU_SIZE = 9; // before "Show all"
const PAGE_SIZE = 48;
const NEAR_SIZE = 24; // closest places shown at first, and added by "Show more"
const editMode = new URLSearchParams(location.search).get("edit") === "1";

let places = [];
let loaded = false;
let showWholeMenu = false;
let showAllFavorites = false;
let othersPage = 1;
let chosenLetter = null; // the one a visitor jumped to on this page
let here = null; // { lat, lng } while "Near me" is on. It is never sent to the server.
let nearShown = NEAR_SIZE;
let addEditControls = () => {}; // set by edit.js
let onlyHidden = () => false; // set by edit.js
let createVisitorRating = () => ""; // set by accounts.js

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The server answered ${response.status}.`);
  return data;
}

function setPlaces(list) {
  places = list.sort((a, b) => a.name.localeCompare(b.name));
  loaded = true;
  $("placeNames").replaceChildren(...places.map((place) => element("option", { value: placeLabel(place) })));
  render();
}

function placeLabel({ name, address }) {
  return address ? `${name}, ${address}` : name;
}

function visiblePlaces() {
  const region = $("region").value;
  const words = simplify($("search").value).split(/\s+/).filter(Boolean);
  const reviewedOnly = $("reviewedOnly").checked;
  return places.filter((place) => {
    if (region !== "All" && place.region !== region) return false;
    if (reviewedOnly && !isReviewed(place)) return false;
    if (onlyHidden() && !place.hidden) return false;
    const text = simplify(`${place.name} ${place.address}`);
    return words.every((word) => text.includes(word));
  });
}

function mapsLink(place, className = "maps-link", textContent = "Google Maps") {
  const query = new URLSearchParams({ api: 1, query: `${place.name}, ${place.address || "San Diego County"}` });
  const link = element("a", {
    className, textContent, target: "_blank", rel: "noopener", href: `https://www.google.com/maps/search/?${query}`,
  });
  link.setAttribute("aria-label", `${place.name} on Google Maps`);
  return link;
}

// Asks which map app to use on phones, see directions.js.
function directionsLink(place, textContent) {
  return setUpDirections(mapsLink(place, "maps-link", textContent), place);
}

// ratings.html explains both numbers.
const MIN_FAVORITE_RATINGS = 3; // so an owner or a friend can't make a place a favorite alone
const MIN_FAVORITE_AVERAGE = 3.5;

// Visitors rated it, and Jerberto hasn't been there yet.
function isFavorite(place) {
  const { average, count } = place.visitorRating || {};
  return !isReviewed(place) && count >= MIN_FAVORITE_RATINGS && average >= MIN_FAVORITE_AVERAGE;
}

function render() {
  if (!loaded) return;
  const shown = visiblePlaces();
  $("nearSection").hidden = !here || !shown.length;
  if (here) drawNear(shown);
  else drawSections(shown);
  let status = "";
  if (!shown.length) {
    status = $("reviewedOnly").checked ? "Jerberto hasn’t rated a place like that yet." : "No restaurants found. If we’re missing one, suggest it below.";
  }
  $("status").textContent = status;
  drawPlaces(shown);
}

// Without a position on the map, a place comes last.
function byDistance(list) {
  const far = (place) => (place.lat === null ? Infinity : distance(here, place));
  return list.map((place) => [far(place), place]).sort(([a], [b]) => (a === b ? 0 : a - b)).map(([, place]) => place);
}

function createAddress(place) {
  const line = element("p", {}, place.address || place.region);
  if (here && place.lat !== null) {
    line.prepend(element("strong", { className: "distance", textContent: milesText(distance(here, place)) }), " ");
  }
  return line;
}

// One list, closest first, where the rated places keep their cards.
function drawNear(shown) {
  for (const id of ["reviewedSection", "favoritesSection", "othersSection"]) $(id).hidden = true;
  for (const id of ["reviewed", "favorites", "others"]) $(id).replaceChildren();
  const closest = byDistance(shown).slice(0, nearShown);
  $("near").replaceChildren(...closest.map((place) => {
    if (isReviewed(place)) return createCard(place);
    return isFavorite(place) ? createFavorite(place) : createRow(place);
  }));
  $("moreNear").hidden = closest.length === shown.length;
}

function drawSections(shown) {
  $("near").replaceChildren();
  const reviewed = shown.filter(isReviewed).sort((a, b) => (b.jerbertoRating ?? -1) - (a.jerbertoRating ?? -1));
  const favorites = shown.filter(isFavorite).sort(({ visitorRating: a }, { visitorRating: b }) => b.average - a.average || b.count - a.count);
  const others = shown.filter((place) => !isReviewed(place) && !isFavorite(place));
  const menu = showWholeMenu || $("reviewedOnly").checked ? reviewed : reviewed.slice(0, MENU_SIZE);
  $("reviewed").replaceChildren(...menu.map(createCard));
  const favoritesShown = showAllFavorites ? favorites : favorites.slice(0, MENU_SIZE);
  $("favorites").replaceChildren(...favoritesShown.map(createFavorite));
  drawOthers(others);
  $("moreReviewed").hidden = menu.length === reviewed.length;
  $("moreReviewed").textContent = `Show all ${reviewed.length} on Jerberto’s menu`;
  $("moreFavorites").hidden = favoritesShown.length === favorites.length;
  $("moreFavorites").textContent = `Show all ${favorites.length} visitor favorites`;
  $("reviewedSection").hidden = !reviewed.length;
  $("favoritesSection").hidden = !favorites.length;
  $("othersSection").hidden = !others.length;
}

const LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

// Names that start with a number or a sign are under #, which is also where they sort.
function letterOf({ name }) {
  const first = simplify(name).charAt(0).toUpperCase();
  return LETTERS.includes(first) ? first : "#";
}

// One page of the places still to try, with a heading where each letter starts.
function drawOthers(others) {
  const pageCount = Math.max(1, Math.ceil(others.length / PAGE_SIZE));
  othersPage = Math.min(othersPage, pageCount);
  const start = (othersPage - 1) * PAGE_SIZE;
  const onPage = others.slice(start, start + PAGE_SIZE);
  $("letters").hidden = $("pages").hidden = pageCount === 1;
  $("others").replaceChildren(...onPage.flatMap((place, index) => {
    const letter = letterOf(place);
    if (pageCount === 1 || (index && letterOf(onPage[index - 1]) === letter)) return [createRow(place)];
    return [element("h3", { className: "letter", id: `letter-${letter}`, tabIndex: -1, textContent: letter }), createRow(place)];
  }));
  if (pageCount === 1) return;

  const currentLetter = chosenLetter || letterOf(onPage[0]);
  $("letters").replaceChildren(...LETTERS.map((letter) => {
    const first = others.findIndex((place) => letterOf(place) === letter);
    const button = createPageButton(letter, letter === currentLetter, () => {
      showOthersPage(Math.floor(first / PAGE_SIZE) + 1, letter);
    });
    if (letter === "#") button.setAttribute("aria-label", "Numbers");
    button.disabled = first === -1;
    return button;
  }));

  const previous = createPageButton("Previous", false, () => showOthersPage(othersPage - 1));
  previous.disabled = othersPage === 1;
  const next = createPageButton("Next", false, () => showOthersPage(othersPage + 1));
  next.disabled = othersPage === pageCount;
  const numbers = element("div", { className: "page-numbers" });
  let last = 0;
  for (const page of new Set([1, othersPage - 1, othersPage, othersPage + 1, pageCount])) {
    if (page <= last || page > pageCount) continue;
    if (page > last + 1) numbers.append(element("span", { textContent: "…" }));
    const button = createPageButton(String(page), page === othersPage, () => showOthersPage(page));
    button.setAttribute("aria-label", `Page ${page}`);
    numbers.append(button);
    last = page;
  }
  $("pages").replaceChildren(previous, numbers, next);
}

function createPageButton(textContent, isCurrent, onClick) {
  const button = element("button", { type: "button", textContent });
  if (isCurrent) button.setAttribute("aria-current", "true");
  button.addEventListener("click", onClick);
  return button;
}

// Goes to the start of a page, or to a letter on it.
function showOthersPage(page, letter = null) {
  othersPage = page;
  chosenLetter = letter;
  render();
  const heading = letter ? $(`letter-${letter}`) : $("others").querySelector(".letter");
  heading.focus({ preventScroll: true }); // the button that was pressed is gone
  (letter ? heading : $("othersSection")).scrollIntoView();
}

// A place without a photo gets a drawing that suits its name, always the same one.
function createPhoto(place) {
  const drawing = () => element("img", { className: "photo drawing", src: drawingFor(place), alt: "", loading: "lazy" });
  if (!place.photo) {
    const picture = drawing();
    // On the editing page, Jerberto adds photos with Edit.
    return place.videoUrl || editMode ? picture : element("div", { className: "photo-frame" }, picture, createAddPhotoButton(place));
  }
  const image = element("img", { className: "photo", alt: `Photo from ${place.name}`, loading: "lazy", src: place.photo });
  image.addEventListener("error", () => image.replaceWith(drawing()));
  return image;
}

function createAddPhotoButton(place) {
  const button = element("button", { type: "button", className: "add-photo", title: "Add a photo" });
  button.setAttribute("aria-label", `Add a photo of ${place.name}`);
  button.addEventListener("click", () => openPhotoForm(place));
  return button;
}

function createWatchButton(place) {
  const button = element("button", { type: "button", className: "watch", textContent: "Watch review" });
  button.setAttribute("aria-label", `Watch review of ${place.name}`);
  button.addEventListener("click", () => showVideo(place));
  return button;
}

// The buttons for a place's reviews, and the written one, which stays hidden until its button is pressed.
function createReviews(place) {
  const buttons = element("div", { className: "review-buttons" });
  if (!place.writtenReview) {
    if (place.videoUrl) buttons.append(createWatchButton(place));
    return [buttons];
  }
  const review = element("p", { className: "written-review", textContent: place.writtenReview, hidden: true });
  const button = element("button", { type: "button", className: "read", textContent: "Read review" });
  button.setAttribute("aria-label", `Read review of ${place.name}`);
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => {
    review.hidden = !review.hidden;
    button.setAttribute("aria-expanded", String(!review.hidden));
  });
  buttons.append(button);
  if (place.videoUrl) buttons.append(createWatchButton(place));
  return [buttons, review];
}

// A place Jerberto has reviewed. Its name leads to its own page.
function createCard(place) {
  const name = place.page ? element("a", { href: place.page, textContent: place.name }) : place.name;
  const top = element(
    "div",
    { className: "card-top" },
    element("div", {}, element("h3", {}, name), createAddress(place))
  );
  if (place.jerbertoRating !== null) {
    const score = element("div", { className: "score", textContent: place.jerbertoRating.toFixed(1) });
    score.setAttribute("role", "img");
    score.setAttribute("aria-label", `Jerberto's Rating: ${place.jerbertoRating} out of 5`);
    top.append(score);
  }
  const [buttons, ...review] = createReviews(place);
  const bottom = element("div", { className: "card-bottom" }, directionsLink(place, "See it on Google Maps"), buttons);
  const body = element("div", { className: "card-body" }, top, bottom, ...review, createVisitorRating(place));
  const card = element("article", { className: "card" }, createPhoto(place), body);
  addEditControls(place, body);
  return card;
}

// A place only visitors have rated.
function createFavorite(place) {
  const { average, count } = place.visitorRating;
  const score = element(
    "div",
    { className: "visitor-score" },
    element("span", { textContent: "Visitors" }),
    element("strong", { textContent: average.toFixed(1) }),
    element("span", { textContent: `(${count} ratings)` })
  );
  const top = element(
    "div",
    { className: "card-top" },
    element("div", {}, element("h3", { textContent: place.name }), createAddress(place)),
    score
  );
  const bottom = element("div", { className: "card-bottom" }, directionsLink(place, "See it on Google Maps"), createVisitorRating(place));
  const body = element("div", { className: "card-body" }, top, element("p", { className: "not-yet", textContent: "Jerberto hasn’t been here yet" }), bottom);
  const card = element("article", { className: "card favorite" }, createPhoto(place), body);
  addEditControls(place, body);
  return card;
}

// A place still to try.
function createRow(place) {
  const row = element(
    "article",
    { className: "row" },
    createPhoto(place),
    element("div", {}, element("h3", { textContent: place.name }), createAddress(place)),
    directionsLink(place, "Google Maps"),
    createVisitorRating(place)
  );
  addEditControls(place, row);
  return row;
}

function showVideo(place) {
  const { videoUrl, youtubeId, upright, name } = place;
  const player = youtubeId
    ? element("iframe", {
        src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}?autoplay=1`,
        allow: "autoplay; fullscreen",
        referrerPolicy: "strict-origin-when-cross-origin", // YouTube refuses to play without one
        title: "Video review",
      })
    : element("video", { src: videoUrl, controls: true, autoplay: true });
  const close = element("button", { type: "button", textContent: "Close" });
  const dialog = element(
    "dialog",
    { className: upright ? "video-dialog upright" : "video-dialog" },
    element("div", { className: "video-head" }, element("h2", { textContent: name }), close),
    player
  );
  // A video file only tells its shape once it starts loading.
  player.addEventListener("loadedmetadata", () => dialog.classList.toggle("upright", player.videoHeight > player.videoWidth));
  dialog.setAttribute("aria-label", `Video review of ${name}`);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close()); // the backdrop
  dialog.addEventListener("close", () => dialog.remove()); // also stops the video
  document.body.append(dialog);
  dialog.showModal();
}

// Map. MapLibre and the map tiles are only loaded when someone opens it.

let map = null; // once ready
let mapLoading = null;
let markers = [];
let needsFit = false; // the filters changed while the list was showing
let pickPosition = null; // set while the editing page waits for a tap on the map

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = element("script", { src });
    script.addEventListener("load", resolve);
    script.addEventListener("error", () => reject(new Error("The map could not be loaded. Please try again.")));
    document.head.append(script);
  });
}

async function createMap() {
  if (!document.querySelector('link[href="vendor/maplibre-gl.css"]')) {
    document.head.append(element("link", { rel: "stylesheet", href: "vendor/maplibre-gl.css" }));
  }
  if (!window.maplibregl) await loadScript("vendor/maplibre-gl.js");
  const created = new maplibregl.Map({
    container: "map",
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: [-117.1, 32.95],
    zoom: 8.5,
    dragRotate: false,
    pitchWithRotate: false,
  });
  created.touchZoomRotate.disableRotation();
  created.addControl(new maplibregl.NavigationControl({ showCompass: false }));
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Error("The map could not be loaded. Please try again."));
      created.once("load", resolve);
      setTimeout(fail, 20_000); // no effect once loaded
      created.on("error", ({ error }) => {
        console.error("Map:", error);
        if (!created.getStyle()) fail(); // a missing tile or two is fine
      });
    });
  } catch (err) {
    created.remove();
    throw err;
  }
  created.addSource("places", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  created.addLayer({
    id: "places",
    type: "circle",
    source: "places",
    paint: {
      "circle-color": "#C93D1B",
      "circle-stroke-color": "#FFF6E8",
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 13, 8],
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 13, 2],
    },
  });
  created.on("click", (event) => {
    if (pickPosition) return pickPosition(event.lngLat);
    const { x, y } = event.point;
    const [dot] = created.queryRenderedFeatures([[x - 8, y - 8], [x + 8, y + 8]], { layers: ["places"] });
    const place = dot && places.find(({ id }) => id === dot.properties.id);
    if (place) showPopup(place);
  });
  created.on("mouseenter", "places", () => (created.getCanvas().style.cursor = "pointer"));
  created.on("mouseleave", "places", () => (created.getCanvas().style.cursor = ""));
  return created;
}

function showPopup(place) {
  const content = element("div", {}, element("h3", { textContent: place.name }), element("p", { textContent: place.address }), directionsLink(place, "See it on Google Maps"));
  content.append(...createReviews(place), createVisitorRating(place));
  map.easeTo({ center: [place.lng, place.lat] }); // so the popup fits on a phone
  new maplibregl.Popup({ className: "map-popup", anchor: "bottom", offset: place.jerbertoRating === null ? 8 : 26, maxWidth: "280px" })
    .setLngLat([place.lng, place.lat])
    .setDOMContent(content)
    .addTo(map);
}

// The score in the logo's magnifying glass.
function createMarker(place) {
  const button = element("button", { type: "button", className: "score map-score", textContent: place.jerbertoRating.toFixed(1) });
  button.setAttribute("aria-label", `${place.name}, Jerberto's Rating ${place.jerbertoRating}`);
  button.addEventListener("click", (event) => {
    event.stopPropagation(); // the map would close the popup again
    showPopup(place);
  });
  // The holder is what the map moves around.
  return new maplibregl.Marker({ element: element("div", {}, button) }).setLngLat([place.lng, place.lat]);
}

function drawPlaces(shown) {
  if (!map) return;
  const located = shown.filter((place) => place.lat !== null);
  map.getSource("places").setData({
    type: "FeatureCollection",
    features: located.filter((place) => place.jerbertoRating === null).map(({ id, lat, lng }) => ({
      type: "Feature", properties: { id }, geometry: { type: "Point", coordinates: [lng, lat] },
    })),
  });
  markers.forEach((marker) => marker.remove());
  markers = located.filter((place) => place.jerbertoRating !== null).map((place) => createMarker(place).addTo(map));
  if (here) {
    const dot = element("div", { className: "you-are-here", title: "You are here" });
    markers.push(new maplibregl.Marker({ element: dot }).setLngLat([here.lng, here.lat]).addTo(map));
  }
}

function fitMap() {
  needsFit = !map || $("map").hidden;
  let located = visiblePlaces().filter((place) => place.lat !== null);
  if (needsFit || !located.length) return;
  if (here) located = [here, ...byDistance(located).slice(0, 8)];
  const bounds = new maplibregl.LngLatBounds();
  located.forEach(({ lng, lat }) => bounds.extend([lng, lat]));
  map.fitBounds(bounds, { padding: 40, maxZoom: 15, animate: false });
}

function showMapView(showMap) {
  $("map").hidden = !showMap;
  $("results").hidden = showMap;
  $("toggleView").textContent = showMap ? "Show list" : "Show map";
}

async function openMap() {
  showMapView(true);
  if (map) {
    map.resize();
    if (needsFit) fitMap();
    return;
  }
  $("status").textContent = "Loading the map...";
  mapLoading ??= createMap();
  try {
    map = await mapLoading;
    render();
    fitMap();
  } catch (err) {
    mapLoading = null;
    showMapView(false);
    $("status").textContent = err.message;
    throw err;
  }
}

// Suggestions and visitors' photos

const PHOTO_SIZE = 1000; // pixels, longest side
const MAX_PHOTO_BYTES = 600_000;

// A smaller JPEG, which also leaves out the location a phone stores in its photos.
async function shrinkPhoto(file) {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("That photo can't be opened here. Try a JPEG or PNG.");
  });
  const scale = Math.min(1, PHOTO_SIZE / Math.max(picture.width, picture.height));
  const canvas = element("canvas", { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
  const context = canvas.getContext("2d");
  context.fillStyle = "#FFF6E8"; // behind transparent pictures
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  let jpeg;
  for (const quality of [0.8, 0.6, 0.4]) {
    jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (jpeg && jpeg.size <= MAX_PHOTO_BYTES) return jpeg;
  }
  throw new Error("That photo can't be made small enough. Try another one.");
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result.split(",")[1]));
    reader.addEventListener("error", () => reject(new Error("That photo can't be read. Try another one.")));
    reader.readAsDataURL(blob);
  });
}

function suggestedPlace() {
  return places.find((place) => placeLabel(place) === $("suggestForm").elements.name.value);
}

// A restaurant on the list needs a photo instead of an address.
function updateSuggestForm() {
  const { area, photo, photoRights } = $("suggestForm").elements;
  const listed = Boolean(suggestedPlace());
  const [file] = photo.files;
  $("suggestListed").hidden = !listed;
  $("suggestArea").hidden = listed;
  area.required = !listed;
  photo.required = listed;
  $("suggestPhotoLabel").textContent = listed ? "Your photo" : "Your photo (optional)";
  $("suggestPhotoDetails").hidden = !file;
  photoRights.required = Boolean(file);
}

// Opens the form with the restaurant filled in.
function openPhotoForm(place) {
  const form = $("suggestForm");
  const { name, photo } = form.elements;
  if (suggestedPlace() !== place) {
    form.reset(); // a photo or note chosen for another restaurant must not go to this one
    name.value = placeLabel(place);
    updateSuggestForm();
  }
  $("suggestStatus").textContent = "";
  $("suggest").scrollIntoView();
  photo.focus({ preventScroll: true });
}

$("suggestForm").addEventListener("input", updateSuggestForm);
$("suggestForm").elements.photo.addEventListener("change", ({ target }) => {
  URL.revokeObjectURL($("suggestPreview").src);
  $("suggestForm").elements.photoRights.checked = false; // each photo needs its own yes
  if (target.files[0]) $("suggestPreview").src = URL.createObjectURL(target.files[0]);
  updateSuggestForm();
});
$("suggestForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector("button");
  button.disabled = true;
  $("suggestStatus").textContent = "Sending...";
  try {
    const { name, area, note, website, photo, photoRights } = form.elements;
    const suggestion = { name: name.value, area: area.value, note: note.value, website: website.value };
    const listed = suggestedPlace();
    if (listed) suggestion.placeId = listed.id;
    if (photo.files[0]) {
      suggestion.photo = await toBase64(await shrinkPhoto(photo.files[0]));
      suggestion.photoRights = photoRights.checked;
    }
    await requestJson("/api/suggestions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(suggestion),
    });
    form.reset();
    updateSuggestForm();
    $("suggestStatus").textContent = "Thanks! Jerberto will take a look.";
  } catch (err) {
    $("suggestStatus").textContent = err.message;
  }
  button.disabled = false;
});

function filtersChanged() {
  othersPage = 1;
  chosenLetter = null;
  nearShown = NEAR_SIZE;
  render();
}

// "Near me" asks the browser for the location, and pressing it again forgets it.

const LOCATION_ERRORS = {
  1: "We can’t see your location. Allow it for this site in your browser’s settings, then press “Near me” again.",
  3: "Finding your location took too long. Please try again.",
};

function setHere(position) {
  here = position;
  $("nearMe").setAttribute("aria-pressed", String(Boolean(here)));
  filtersChanged();
  fitMap();
}

async function findMe() {
  $("nearStatus").textContent = "Finding your location...";
  try {
    const { coords } = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 15_000, maximumAge: 60_000 });
    });
    $("region").value = "All"; // the closest place may be in another region
    setHere({ lat: coords.latitude, lng: coords.longitude });
    const rough = coords.accuracy > 1500; // meters
    $("nearStatus").textContent = rough
      ? "Your device only shared a rough location, so these distances may be off."
      : "Closest first. Distances are in a straight line.";
  } catch (err) {
    $("nearStatus").textContent = LOCATION_ERRORS[err.code] || "Your location can’t be found right now. You can search by city instead.";
  }
}

let finding = false;
$("nearMe").addEventListener("click", async () => {
  if (finding) return;
  if (here) {
    $("nearStatus").textContent = "";
    return setHere(null);
  }
  finding = true;
  await findMe();
  finding = false;
});
$("moreNear").addEventListener("click", () => {
  nearShown += NEAR_SIZE;
  render();
});
$("region").addEventListener("change", () => {
  filtersChanged();
  fitMap();
});
$("search").addEventListener("input", filtersChanged);
$("reviewedOnly").addEventListener("change", filtersChanged);
$("moreReviewed").addEventListener("click", () => {
  showWholeMenu = true;
  render();
});
$("moreFavorites").addEventListener("click", () => {
  showAllFavorites = true;
  render();
});
$("toggleView").addEventListener("click", () => {
  if ($("map").hidden) openMap().catch(() => {}); // the message is already on the page
  else showMapView(false);
});

// Pages for a city or restaurant link here with a search filled in.
$("search").value ||= new URLSearchParams(location.search).get("q") || "";

requestJson("/api/places")
  .then((data) => loaded || setPlaces(data.places))
  .catch((err) => loaded || ($("status").textContent = err.message));
if (editMode) document.head.append(element("script", { src: "edit.js" }));
