// Jerberto's phone page for quick reviews, /review. It changes only the review, never a place's other details.
// What is typed stays on the phone until it is saved, in case the signal drops or the page reloads.

const $ = (id) => document.getElementById(id);
const MAX_CHOICES = 12;
const PASSWORD = "jerberto-password"; // in sessionStorage, so closing the tab forgets it
const DRAFTS = "jerberto-drafts"; // in localStorage: { place ID: { field: text } }

const form = $("review");
const fields = [...form.querySelectorAll("[name]")];

let password = "";
let places = [];
let place = null; // the one being reviewed
let position = null; // where the phone is

// A browser can block storage. The page works without it.
function read(storage, key) {
  try {
    return window[storage].getItem(key);
  } catch {
    return null;
  }
}
function write(storage, key, value) {
  try {
    if (value === null) window[storage].removeItem(key);
    else window[storage].setItem(key, value);
  } catch {}
}

function api(url, method, body) {
  const isPhoto = body instanceof Blob;
  return requestJson(url, {
    method,
    headers: { Authorization: `Bearer ${password}`, ...(body && { "Content-Type": isPhoto ? "image/jpeg" : "application/json" }) },
    body: body && !isPhoto ? JSON.stringify(body) : body,
  }).catch((err) => {
    throw err instanceof TypeError ? new Error("There is no connection. Please try again.") : err;
  });
}

function show(id) {
  for (const part of ["login", "choose", "review"]) $(part).hidden = part !== id;
  scrollTo(0, 0);
  $(id).querySelector("h1[tabindex]")?.focus({ preventScroll: true });
}

// Signing in

async function open(given) {
  password = given;
  places = (await api("/api/editor", "GET")).places;
  write("sessionStorage", PASSWORD, given);
  write("localStorage", "jerberto", "1"); // so count.js leaves out Jerberto's own visits
  showChoose();
}

$("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  $("loginStatus").textContent = "Opening...";
  try {
    await open($("password").value);
    $("password").value = $("loginStatus").textContent = "";
  } catch (err) {
    $("loginStatus").textContent = err.message;
  }
  button.disabled = false;
});

// Choosing a place

const drafts = () => JSON.parse(read("localStorage", DRAFTS)) || {};

function setDraft(id, values) {
  const { [id]: old, ...others } = drafts();
  const all = values ? { ...others, [id]: values } : others;
  write("localStorage", DRAFTS, Object.keys(all).length ? JSON.stringify(all) : null);
}

// Close enough within the county.
function milesTo({ lat, lng }) {
  return Math.hypot((lat - position.lat) * 69.1, (lng - position.lng) * 69.1 * Math.cos((lat * Math.PI) / 180));
}

function createChoice(choice) {
  const details = [
    position && choice.lat !== null && `${milesTo(choice).toFixed(1)} mi`,
    choice.address || choice.region,
    choice.jerbertoRating !== null && `you gave it ${choice.jerbertoRating.toFixed(1)}`,
    choice.hidden && "hidden from visitors",
  ].filter(Boolean);
  const button = element("button", { type: "button" }, choice.name, element("span", { textContent: details.join(" · ") }));
  button.addEventListener("click", () => openReview(choice));
  return button;
}

function drawChoices() {
  const words = simplify($("search").value).split(/\s+/).filter(Boolean);
  let found = [];
  if (words.length || position) {
    found = places.filter((candidate) => {
      const text = simplify(`${candidate.name} ${candidate.address}`);
      return words.every((word) => text.includes(word));
    });
    const distance = (candidate) => (candidate.lat === null ? Infinity : milesTo(candidate));
    found.sort((a, b) => (position && distance(a) - distance(b)) || a.name.localeCompare(b.name));
  }
  $("choices").replaceChildren(...found.slice(0, MAX_CHOICES).map(createChoice));
  let status = "";
  if (words.length && !found.length) status = "No restaurant like that is on the list.";
  if (found.length > MAX_CHOICES) status = position ? `The ${MAX_CHOICES} nearest:` : `The first ${MAX_CHOICES} of ${found.length}. Type more to narrow it down.`;
  $("chooseStatus").textContent = status;
}

function showChoose() {
  place = null;
  const waiting = places.filter(({ id }) => Object.hasOwn(drafts(), id));
  $("drafts").hidden = !waiting.length;
  $("draftList").replaceChildren(...waiting.map(createChoice));
  drawChoices();
  show("choose");
}

$("search").addEventListener("input", drawChoices);

$("nearby").addEventListener("click", () => {
  $("nearby").disabled = true;
  $("chooseStatus").textContent = "Finding you...";
  const finish = (message) => {
    $("nearby").disabled = false;
    if (message) $("chooseStatus").textContent = message;
  };
  if (!navigator.geolocation) return finish("This phone can’t share its location. Search by name instead.");
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      position = { lat: coords.latitude, lng: coords.longitude };
      $("search").value = "";
      drawChoices();
      finish();
    },
    ({ code }) => finish(code === 1
      ? "Your phone didn’t allow it. Search by name instead, or allow location for this site in Safari’s settings."
      : "Your phone couldn’t find where you are. Try again, or search by name."),
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 }
  );
});

// Writing the review

const savedValue = (name) => String(place[name] ?? "");
const typed = () => Object.fromEntries(fields.map(({ name, value }) => [name, value]));
const changes = () => fields.filter(({ name, value }) => value !== savedValue(name));

function showPreview() {
  const [file] = $("photo").files;
  URL.revokeObjectURL($("preview").src);
  $("preview").hidden = !file;
  if (file) $("preview").src = URL.createObjectURL(file);
}

function openReview(choice) {
  place = choice;
  const draft = drafts()[place.id];
  form.reset();
  showPreview();
  for (const field of fields) field.value = draft?.[field.name] ?? savedValue(field.name);
  $("placeName").textContent = place.name;
  $("placeAddress").textContent = place.address || place.region;
  $("photoLabel").textContent = place.ownPhoto ? "New photo (replaces yours)" : place.visitorPhoto ? "Photo (replaces the visitor’s)" : "Photo";
  $("restored").hidden = !draft;
  $("reviewStatus").textContent = "";
  $("done").hidden = $("donePosting").hidden = true;
  showPosting();
  show("review");
}

// The caption has what is saved, not what is being typed, so the post and the site say the same.
function showPosting() {
  const title = videoTitle(place, places);
  $("videoTitle").value = title ?? place.name;
  $("titleHint").textContent = !title || place.videoUrl || place.hidden
    ? "A public video on YouTube with this title waits on the editing page until you choose where it goes."
    : "With this title, a public video on YouTube is added to this place by itself.";
  $("videoCaption").value = videoCaption(place);
  $("copyStatus").textContent = "";
}

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const text = $(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(text.value);
      $("copyStatus").textContent = button.dataset.copy === "videoTitle" ? "Copied the title." : "Copied the caption.";
    } catch {
      text.select();
      $("copyStatus").textContent = "Your phone didn’t allow it. The text is selected, so you can copy it yourself.";
    }
  });
}

form.addEventListener("input", () => setDraft(place.id, changes().length ? typed() : null));
$("photo").addEventListener("change", showPreview);

$("back").addEventListener("click", () => {
  const [file] = $("photo").files;
  if (file && $("back").dataset.warned !== place.id) {
    $("back").dataset.warned = place.id;
    $("reviewStatus").textContent = "The photo isn’t saved yet and would be dropped. Press “Choose another place” again to leave.";
    $("reviewStatus").scrollIntoView({ block: "center" });
    return;
  }
  showChoose();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const [file] = $("photo").files;
  const changed = changes();
  if (!changed.length && !file) {
    $("reviewStatus").textContent = "There is nothing new to save yet.";
    return;
  }
  const controls = [...form.elements];
  controls.forEach((control) => (control.disabled = true));
  $("reviewStatus").textContent = "Saving...";
  try {
    const url = encodeURIComponent(place.id);
    const jpeg = file && (await shrinkPhoto(file));
    // Both can be sent again, so trying again after a failure is safe.
    if (changed.length) {
      const review = Object.fromEntries(changed.map(({ name, type, value }) => [name, type === "number" ? (value === "" ? null : Number(value)) : value]));
      keep(await api(`/api/places/${url}/review`, "PUT", review));
      setDraft(place.id, null);
    }
    if (jpeg) {
      $("reviewStatus").textContent = "Sending the photo...";
      keep(await api(`/api/photos/${url}`, "PUT", jpeg).catch((err) => {
        throw new Error(`${changed.length ? "Your review is saved, but the photo isn’t. " : ""}${err.message}`);
      }));
    }
    const { name, page, hidden } = place;
    $("done").replaceChildren(`Saved ${name}. `, hidden ? "It is still hidden from visitors." : page ? element("a", { href: page, textContent: "See its page" }) : "");
    $("search").value = "";
    const saved = place;
    $("donePosting").onclick = () => {
      openReview(saved);
      $("posting").scrollIntoView();
      $("posting").querySelector("h2").focus({ preventScroll: true });
    };
    showChoose();
    $("done").hidden = $("donePosting").hidden = false;
  } catch (err) {
    $("reviewStatus").textContent = err.message;
  }
  controls.forEach((control) => (control.disabled = false));
});

function keep(saved) {
  place = saved;
  places = places.map((old) => (old.id === saved.id ? saved : old));
}

const remembered = read("sessionStorage", PASSWORD);
if (remembered) {
  $("loginStatus").textContent = "Opening...";
  open(remembered).then(() => ($("loginStatus").textContent = ""), (err) => ($("loginStatus").textContent = err.message));
}
