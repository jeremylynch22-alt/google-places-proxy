// Each page of results is a billed Google search. Region and name searches start a new
// one; the rating filter and the map only reuse what is already loaded.

const $ = (id) => document.getElementById(id);
const editMode = new URLSearchParams(location.search).get("edit") === "1";

let places = [];
let nextCursor = null;
let currentLoad = 0;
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

async function load({ reset }) {
  const thisLoad = ++currentLoad;
  if (reset) {
    places = [];
    nextCursor = null;
    render();
  }
  const query = new URLSearchParams({ region: $("region").value, name: $("search").value.trim() });
  if (nextCursor) query.set("cursor", nextCursor);

  $("loading").style.display = "block";
  $("loadMore").hidden = true;
  $("status").textContent = "";
  try {
    const data = await requestJson(`/api/restaurants?${query}`);
    if (thisLoad !== currentLoad) return; // a newer search replaced this one
    places = [...new Map([...places, ...data.places].map((place) => [place.id, place])).values()];
    nextCursor = data.nextCursor;
    render();
  } catch (err) {
    if (thisLoad !== currentLoad) return;
    render();
    $("status").textContent = err.message;
    $("loadMore").hidden = false;
  } finally {
    if (thisLoad === currentLoad) $("loading").style.display = "none";
  }
}

function visiblePlaces() {
  const minimum = Number($("rating").value);
  return places.filter((place) => !minimum || place.rating >= minimum);
}

function render() {
  const shown = visiblePlaces();
  $("results").replaceChildren(...shown.map(createCard));
  $("loadMore").hidden = !nextCursor;
  $("status").textContent = shown.length || !currentLoad ? "" : nextCursor ? "No matches yet. Load more to keep looking." : "No restaurants found.";
  renderMarkers(shown);
}

function createCard(place) {
  const card = element("div", { className: "card" });

  if (place.photo) {
    const image = element("img", { alt: place.name, loading: "lazy" });
    image.src = `/api/photo?name=${encodeURIComponent(place.photo.name)}`;
    image.addEventListener("error", () => image.replaceWith(element("div", { className: "no-photo" })));
    card.append(image);
    if (place.photo.credits.length) {
      const credit = element("p", { className: "photo-credit" }, "Photo: ");
      place.photo.credits.forEach(({ name, uri }, i) => {
        if (i) credit.append(", ");
        credit.append(uri ? element("a", { href: uri, target: "_blank", rel: "noopener", textContent: name }) : name);
      });
      card.append(credit);
    }
  } else {
    card.append(element("div", { className: "no-photo" }));
  }

  const title = place.googleMapsUri
    ? element("a", { href: place.googleMapsUri, target: "_blank", rel: "noopener", textContent: place.name })
    : place.name;
  const body = element(
    "div",
    { className: "card-body" },
    element("h3", {}, title),
    element("p", { textContent: place.address }),
    element("p", { textContent: `Google Rating: ${place.rating ?? "N/A"}` })
  );
  if (place.jerbertoRating !== null) {
    body.append(element("p", { textContent: `Jerberto's Rating: ${place.jerbertoRating}` }));
  }
  if (place.videoUrl) {
    const button = element("button", { className: "video-icon", textContent: "📹" });
    button.setAttribute("aria-label", `Watch the video review of ${place.name}`);
    button.addEventListener("click", () => showVideo(place.videoUrl));
    body.append(button);
  }
  if (editMode) body.append(createEditForm(place));
  card.append(body);
  return card;
}

function youtubeId(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  const host = hostname.replace(/^(www|m)\./, "");
  if (host === "youtu.be") return pathname.slice(1);
  if (host === "youtube.com") return searchParams.get("v") || /^\/(?:shorts|embed)\/([^/]+)/.exec(pathname)?.[1];
  return null;
}

function showVideo(url) {
  const id = youtubeId(url);
  const player = id
    ? element("iframe", {
        src: `https://www.youtube.com/embed/${encodeURIComponent(id)}?autoplay=1`,
        allow: "autoplay; fullscreen",
        title: "Video review",
      })
    : element("video", { src: url, controls: true, autoplay: true });
  const close = element("button", { className: "close", textContent: "×" });
  close.setAttribute("aria-label", "Close");
  const modal = element("div", { className: "modal" }, element("div", { className: "modal-content" }, close, player));
  close.addEventListener("click", () => modal.remove());
  document.body.append(modal);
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

function renderMarkers(shown) {
  if (!map) return;
  markers.forEach((marker) => marker.setMap(null));
  markers = shown
    .filter((place) => place.location)
    .map((place) => new google.maps.Marker({ position: place.location, map, title: place.name }));
}

async function toggleMap() {
  const showMap = $("map").style.display !== "block";
  $("map").style.display = showMap ? "block" : "none";
  $("results").style.display = showMap ? "none" : "grid";
  if (!showMap || map) return;
  try {
    await loadMap();
    map = new google.maps.Map($("map"), { zoom: 9, center: { lat: 32.7157, lng: -117.1611 } });
    renderMarkers(visiblePlaces());
  } catch (err) {
    $("map").style.display = "none";
    $("results").style.display = "grid";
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
$("loadMore").addEventListener("click", () => load({ reset: false }));
$("toggleView").addEventListener("click", toggleMap);
load({ reset: true });
