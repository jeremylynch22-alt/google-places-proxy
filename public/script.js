// Each page of results is a billed Google search. Region and name searches start a new
// one; the rating filter and the map only reuse what is already loaded.
// Each reviewed place is a billed lookup too, so those load once per visit and every
// filter reuses them.

const $ = (id) => document.getElementById(id);
const editMode = new URLSearchParams(location.search).get("edit") === "1";

let places = [];
let nextCursor = null;
let reviewedPlaces = [];
let nextReviewed = 0; // null once all are loaded
let reviewedLoading = false;
let currentLoad = 0;
let loading = false;
let loadError = "";
let map = null;
let markers = [];
const drafts = new Map(); // place ID -> { rating, video } typed but not saved yet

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

// Adds places, keeping the ones already loaded.
function mergePlaces(current, added) {
  const known = new Set(current.map((place) => place.id));
  return [...current, ...added.filter((place) => !known.has(place.id))];
}

async function loadReviewed() {
  reviewedLoading = true;
  $("moreReviewed").hidden = true;
  $("reviewedStatus").textContent = "";
  let failure = "";
  try {
    const data = await requestJson(`/api/reviewed?offset=${nextReviewed}`);
    reviewedPlaces = mergePlaces(reviewedPlaces, data.places);
    nextReviewed = data.nextOffset;
  } catch (err) {
    failure = err.message;
  }
  reviewedLoading = false;
  render();
  $("reviewedStatus").textContent = failure;
}

async function load({ reset }) {
  const thisLoad = ++currentLoad;
  if (reset) {
    places = [];
    nextCursor = null;
  }
  const query = new URLSearchParams({ region: $("region").value, name: $("search").value.trim() });
  if (nextCursor) query.set("cursor", nextCursor);

  loading = true;
  loadError = "";
  render();
  try {
    const data = await requestJson(`/api/restaurants?${query}`);
    if (thisLoad !== currentLoad) return; // a newer search replaced this one
    places = mergePlaces(places, data.places);
    nextCursor = data.nextCursor;
  } catch (err) {
    if (thisLoad !== currentLoad) return;
    loadError = err.message;
  }
  loading = false;
  render();
}

function isReviewed(place) {
  return place.jerbertoRating !== null || Boolean(place.videoUrl);
}

function visiblePlaces() {
  const minimum = Number($("rating").value);
  const reviewedOnly = $("reviewedOnly").checked;
  const region = $("region").value;
  const name = $("search").value.trim().toLowerCase();
  const menu = reviewedPlaces.filter(
    (place) => (region === "All" || place.region === region) && place.name.toLowerCase().includes(name)
  );
  // A place in both lists is shown once, as the copy already on the menu.
  const all = [...new Map([...places, ...menu].map((place) => [place.id, place])).values()];
  return all.filter((place) => (!minimum || place.rating >= minimum) && (!reviewedOnly || isReviewed(place)));
}

function render() {
  const shown = visiblePlaces();
  const reviewed = shown.filter(isReviewed).sort((a, b) => (b.jerbertoRating ?? -1) - (a.jerbertoRating ?? -1));
  const others = shown.filter((place) => !isReviewed(place));
  $("reviewed").replaceChildren(...reviewed.map(createCard));
  $("others").replaceChildren(...others.map(createRow));
  $("moreReviewed").hidden = reviewedLoading || nextReviewed === null;
  $("reviewedSection").hidden = !reviewed.length && (reviewedLoading || nextReviewed === null);
  $("othersSection").hidden = !others.length;
  $("loading").hidden = !loading;
  // Searching finds no reviewed places that Jerberto's menu doesn't have.
  const canLoadMore = Boolean(nextCursor || loadError) && !$("reviewedOnly").checked;
  $("loadMore").hidden = loading || !canLoadMore;
  let status = loadError;
  if (!status && !shown.length && !loading && !reviewedLoading) {
    status = canLoadMore ? "No matches yet. Load more to keep looking." : "No restaurants found.";
  }
  $("status").textContent = status;
  renderMarkers(shown);
}

function createPhoto(place) {
  const placeholder = () => element("img", { className: "photo placeholder", src: "images/no-photo.webp", alt: "" });
  if (!place.photo) return placeholder();
  const image = element("img", { className: "photo", alt: place.name, loading: "lazy" });
  image.src = `/api/photo?name=${encodeURIComponent(place.photo.name)}`;
  image.addEventListener("error", () => {
    image.closest("article")?.querySelector(".photo-credit")?.remove(); // the drawing is not theirs
    image.replaceWith(placeholder());
  });
  return image;
}

// Google requires the photographer's name wherever a photo is shown.
function createPhotoCredit(place) {
  if (!place.photo?.credits.length) return "";
  const credit = element("p", { className: "photo-credit" }, "Photo: ");
  place.photo.credits.forEach(({ name, uri }, i) => {
    if (i) credit.append(", ");
    credit.append(uri ? element("a", { href: uri, target: "_blank", rel: "noopener", textContent: name }) : name);
  });
  return credit;
}

function createName(place) {
  return element(
    "h3",
    {},
    place.googleMapsUri
      ? element("a", { href: place.googleMapsUri, target: "_blank", rel: "noopener", textContent: place.name })
      : place.name
  );
}

// A place Jerberto has reviewed.
function createCard(place) {
  const top = element(
    "div",
    { className: "card-top" },
    element("div", {}, createName(place), element("p", { textContent: place.address }))
  );
  if (place.jerbertoRating !== null) {
    const score = element("div", { className: "score", textContent: place.jerbertoRating.toFixed(1) });
    score.setAttribute("role", "img");
    score.setAttribute("aria-label", `Jerberto's Rating: ${place.jerbertoRating} out of 5`);
    top.append(score);
  }

  const bottom = element(
    "div",
    { className: "card-bottom" },
    element("span", {}, "Google rating ", element("strong", { textContent: place.rating ?? "N/A" }))
  );
  if (place.videoUrl) {
    const button = element("button", { type: "button", className: "watch", textContent: "Watch review" });
    button.setAttribute("aria-label", `Watch review of ${place.name}`);
    button.addEventListener("click", () => showVideo(place));
    bottom.append(button);
  }

  const body = element("div", { className: "card-body" }, top, bottom, createPhotoCredit(place));
  if (editMode) body.append(createEditForm(place));
  return element("article", { className: "card" }, createPhoto(place), body);
}

// A place still to try.
function createRow(place) {
  const row = element(
    "article",
    { className: "row" },
    createPhoto(place),
    element("div", {}, createName(place), element("p", { textContent: place.address }), createPhotoCredit(place)),
    element("div", { className: "google-score" }, element("strong", { textContent: place.rating ?? "N/A" }), "Google")
  );
  if (editMode) row.append(createEditForm(place));
  return row;
}

function youtubeId(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  const host = hostname.replace(/^(www|m)\./, "");
  if (host === "youtu.be") return pathname.slice(1);
  if (host === "youtube.com") return searchParams.get("v") || /^\/(?:shorts|embed)\/([^/]+)/.exec(pathname)?.[1];
  return null;
}

function showVideo({ name, videoUrl }) {
  const id = youtubeId(videoUrl);
  const player = id
    ? element("iframe", {
        src: `https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1`,
        allow: "autoplay; fullscreen",
        title: "Video review",
      })
    : element("video", { src: videoUrl, controls: true, autoplay: true });
  const close = element("button", { type: "button", textContent: "Close" });
  const dialog = element(
    "dialog",
    { className: "video-dialog" },
    element("div", { className: "video-head" }, element("h2", { textContent: name }), close),
    player
  );
  dialog.setAttribute("aria-label", `Video review of ${name}`);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close()); // the backdrop
  dialog.addEventListener("close", () => dialog.remove()); // also stops the video
  document.body.append(dialog);
  dialog.showModal();
}

function createEditForm(place) {
  // The list is redrawn when it changes, so put back anything typed but not saved.
  const draft = drafts.get(place.id);
  const rating = element("input", {
    type: "number", min: 0, max: 5, step: 0.1, value: draft?.rating ?? place.jerbertoRating ?? "",
  });
  const video = element("input", { type: "url", placeholder: "https://", value: draft?.video ?? place.videoUrl ?? "" });
  const message = element("p", { textContent: draft ? "Not saved yet." : "" });
  const form = element(
    "form",
    { className: "edit-form" },
    element("label", {}, "Jerberto's Rating (0 to 5)", rating),
    element("label", {}, "Video link", video),
    element("button", { textContent: "Save" }),
    message
  );
  form.addEventListener("input", () => {
    drafts.set(place.id, { rating: rating.value, video: video.value });
    message.textContent = "Not saved yet.";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitted = drafts.get(place.id);
    message.textContent = "Saving...";
    try {
      const saved = await requestJson(`/api/reviews/${encodeURIComponent(place.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${$("password").value}` },
        body: JSON.stringify({
          jerbertoRating: rating.value === "" ? null : Number(rating.value),
          videoUrl: video.value.trim() || null,
        }),
      });
      Object.assign(place, saved);
      const summary = saved.jerbertoRating === null ? "no rating" : saved.jerbertoRating;
      // Anything typed while this was saving is still unsaved.
      if (drafts.get(place.id) === submitted) {
        drafts.delete(place.id);
        message.textContent = `Saved ${summary} for ${place.name}.`;
      } else {
        message.textContent = `Saved ${summary} for ${place.name}. Your latest change is not saved yet.`;
      }
    } catch (err) {
      message.textContent = err.message;
    }
  });
  return form;
}

let mapLoading = null;
function loadMap() {
  if (!mapLoading) {
    mapLoading = requestJson("/api/maps-key").then(
      ({ key }) =>
        new Promise((resolve, reject) => {
          window.initMap = resolve;
          const script = element("script", {
            src: `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=initMap&loading=async`,
          });
          script.addEventListener("error", () => reject(new Error("The map could not be loaded.")));
          document.head.append(script);
        })
    );
    mapLoading.catch(() => (mapLoading = null));
  }
  return mapLoading;
}

// The score in the logo's magnifying glass, or a red dot for a place still to try.
function markerIcon(place) {
  if (place.jerbertoRating === null) {
    return { path: google.maps.SymbolPath.CIRCLE, scale: 7, fillColor: "#C93D1B", fillOpacity: 1, strokeColor: "#FFF6E8", strokeWeight: 2 };
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="58" height="58"><path d="M36 36l14 14" stroke="#331A08" stroke-width="10" stroke-linecap="round"/><circle cx="23" cy="23" r="20" fill="#331A08" stroke="#331A08" stroke-width="6"/><circle cx="23" cy="23" r="18" fill="none" stroke="#FFF6E8" stroke-width="3"/><text x="23" y="29" text-anchor="middle" font-family="Arial Narrow,Arial,sans-serif" font-weight="700" font-size="16" fill="#F5AE2E">${place.jerbertoRating.toFixed(1)}</text></svg>`;
  return { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, anchor: new google.maps.Point(23, 23) };
}

function renderMarkers(shown) {
  if (!map) return;
  markers.forEach((marker) => marker.setMap(null));
  markers = shown
    .filter((place) => place.location)
    .map((place) => new google.maps.Marker({
      position: place.location, map, title: place.name, icon: markerIcon(place), zIndex: place.jerbertoRating === null ? 1 : 2,
    }));
}

function showMapView(showMap) {
  $("map").style.display = showMap ? "block" : "none";
  $("results").hidden = showMap;
  $("toggleView").textContent = showMap ? "Show list" : "Show map";
}

async function toggleMap() {
  const showMap = !$("results").hidden;
  showMapView(showMap);
  if (!showMap || map) return;
  try {
    await loadMap();
    map = new google.maps.Map($("map"), { zoom: 9, center: { lat: 32.7157, lng: -117.1611 } });
    renderMarkers(visiblePlaces());
  } catch (err) {
    showMapView(false);
    $("status").textContent = err.message;
  }
}

if (editMode) {
  const password = element("input", { type: "password", id: "password", placeholder: "Editing password" });
  document.querySelector(".filters").append(password);
}
$("region").addEventListener("change", () => load({ reset: true }));
$("search").addEventListener("change", () => load({ reset: true })); // fires on Enter, not on each letter
$("rating").addEventListener("change", render);
$("reviewedOnly").addEventListener("change", render);
$("moreReviewed").addEventListener("click", loadReviewed);
$("loadMore").addEventListener("click", () => load({ reset: false }));
$("toggleView").addEventListener("click", toggleMap);
loadReviewed();
load({ reset: true });
