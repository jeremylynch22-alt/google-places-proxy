// The editing page, /?edit=1. Runs after script.js and uses its functions.
// Forms are kept while the list is redrawn, so nothing typed gets lost.

let password = "";
const openForms = new Map(); // place ID -> form

const tools = element("section", { className: "edit-tools" });
$("results").prepend(tools);

function api(url, method, body) {
  const isPhoto = body instanceof Blob;
  return requestJson(url, {
    method,
    headers: { Authorization: `Bearer ${password}`, ...(body && { "Content-Type": isPhoto ? "image/jpeg" : "application/json" }) },
    body: body && !isPhoto ? JSON.stringify(body) : body,
  });
}

function quietButton(textContent, onClick) {
  const button = element("button", { type: "button", className: "quiet", textContent });
  button.addEventListener("click", onClick);
  return button;
}

// Runs an action once at a time and shows how it went.
async function attempt(form, message, working, action) {
  const controls = [...form.querySelectorAll("button, input, select")];
  controls.forEach((control) => (control.disabled = true));
  message.textContent = working;
  try {
    message.textContent = (await action()) || "";
  } catch (err) {
    message.textContent = err.message;
  }
  controls.forEach((control) => (control.disabled = false));
}

function showLogin() {
  const input = element("input", { type: "password", required: true, autocomplete: "current-password" });
  const message = element("p");
  message.setAttribute("role", "status");
  const form = element("form", { className: "edit-form" }, element("label", {}, "Editing password", input), element("button", { textContent: "Start editing" }), message);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    password = input.value;
    attempt(form, message, "Opening...", async () => {
      const editor = await api("/api/editor", "GET");
      addEditControls = addControls;
      showTools(editor);
      showVisits();
      try {
        localStorage.setItem("jerberto", "1"); // so count.js leaves out Jerberto's own visits
      } catch {} // the browser blocks storage
      setPlaces(editor.places);
      updateHiddenFilter();
    });
  });
  tools.replaceChildren(form);
}

function showTools({ oldReviews, suggestions, videos }) {
  const newPlace = element("div");
  const addButton = quietButton("Add a restaurant", () => {
    if (!newPlace.children.length) newPlace.append(createPlaceForm(null, { onClose: () => newPlace.replaceChildren() }));
  });
  const phonePage = element("p", {}, "At a restaurant? ", element("a", { href: "/review", textContent: "Quick review on your phone" }));
  const upload = element("div");
  const uploadButton = quietButton("Upload a spreadsheet", () => {
    if (!upload.children.length) upload.append(createUpload(() => upload.replaceChildren()));
  });
  tools.replaceChildren(phonePage, element("div", { className: "actions" }, addButton, uploadButton), newPlace, upload);

  if (videos.length) {
    const section = element(
      "section",
      {},
      element("h2", { textContent: "Your new YouTube videos" }),
      element("p", { textContent: "Their titles didn’t say clearly enough which restaurant they’re about, or the restaurant already has a video. Choose where each one goes." })
    );
    videos.forEach((video) => section.append(createVideo(video)));
    tools.append(section);
  }
  if (suggestions.length) {
    const section = element("section", {}, element("h2", { textContent: "Suggestions and photos from visitors" }));
    suggestions.forEach((suggestion) => section.append(createSuggestion(suggestion)));
    tools.append(section);
  }
  if (oldReviews.length) {
    const section = element(
      "section",
      {},
      element("h2", { textContent: "Match your earlier ratings" }),
      element("p", { textContent: "These were saved with the Google version of the site. Choose the restaurant each one belongs to, and its rating and video move over." })
    );
    oldReviews.forEach((review) => section.append(createMatch(review)));
    tools.append(section);
  }
}

// Many reviews at once. spreadsheet.js reads the file and finds what would change.
function createUpload(onClose) {
  const message = element("p");
  message.setAttribute("role", "status");
  const file = element("input", { type: "file", accept: ".xlsx" });
  const plan = element("div");
  const form = element("div", { className: "edit-form" });
  const list = (title, lines) => element("details", { open: lines.length <= 10 }, element("summary", { textContent: title }), element("ul", {}, ...lines.map((line) => element("li", { textContent: line }))));
  const reviewLine = (review) => `${placeLabel(review.place)}: ${describeChanges(review)}${review.place.hidden ? " (hidden from visitors)" : ""}`;
  const count = (number, one, many) => `${number.toLocaleString("en-US")} ${number === 1 ? one : many}`;

  const download = quietButton("Download the template", () => attempt(form, message, "Preparing...", async () => {
    const response = await fetch("/review-template.xlsx");
    if (!response.ok) throw new Error("The template could not be loaded. Please try again.");
    const href = URL.createObjectURL(await fillTemplate(await response.arrayBuffer(), places));
    element("a", { href, download: "jerbertos-reviews.xlsx" }).click();
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
    return "Downloaded. Fill it in, then choose the file here.";
  }));

  // One at a time, so a lost connection leaves every restaurant either done or untouched.
  const save = (reviews) => attempt(form, message, "Saving...", async () => {
    const saved = [];
    const failed = [];
    for (const review of reviews) {
      message.textContent = `Saving ${saved.length + failed.length + 1} of ${reviews.length}. Keep this page open.`;
      try {
        saved.push(await api(`/api/places/${encodeURIComponent(review.place.id)}/review`, "PUT", review.changes));
      } catch (err) {
        failed.push(`${placeLabel(review.place)}: ${err.message}`);
      }
    }
    replacePlaces(saved);
    file.value = "";
    plan.replaceChildren(...(failed.length ? [list(`${count(failed.length, "review was", "reviews were")} not saved`, failed), element("p", { textContent: "Upload the same file again to try those again." })] : []));
    return `Saved ${count(saved.length, "review", "reviews")}.`;
  });

  file.addEventListener("change", () => {
    plan.replaceChildren();
    if (!file.files.length) return;
    attempt(form, message, "Checking...", async () => {
      let sheets;
      try {
        sheets = await readSheets(await file.files[0].arrayBuffer());
      } finally {
        file.value = ""; // so the same file can be chosen again after a correction
      }
      places = (await api("/api/editor", "GET")).places; // reviews may have been added elsewhere since this page was opened
      updateHiddenFilter();
      setPlaces(places);
      const { reviews, same, problems } = checkReviews(sheets, places);
      const added = reviews.filter(({ exists }) => !exists);
      const existing = reviews.filter(({ exists }) => exists);
      if (problems.length) plan.append(list(`${count(problems.length, "problem", "problems")}. ${problems.length === 1 ? "This is" : "These are"} left out`, problems));
      if (added.length) plan.append(list(count(added.length, "new review", "new reviews"), added.map(reviewLine)));
      if (existing.length) {
        plan.append(
          list(`${count(existing.length, "restaurant already has", "restaurants already have")} a review`, existing.map(reviewLine)),
          element("p", { textContent: "Do you want to replace what’s on the site, or skip these? Replacing only changes what is listed here. Empty cells leave the site as it is." })
        );
      }
      if (same) plan.append(element("p", { textContent: `${count(same, "row is", "rows are")} already on the site exactly like this.` }));
      const actions = element("div", { className: "actions" });
      const button = (textContent, chosen) => {
        const choice = element("button", { type: "button", textContent });
        choice.addEventListener("click", () => save(chosen));
        actions.append(choice);
      };
      if (existing.length) {
        button(added.length ? `Add ${added.length} and replace ${existing.length}` : `Replace ${existing.length}`, reviews);
        if (added.length) button(`Add ${added.length} and skip ${existing.length}`, added);
      } else if (added.length) button(`Add ${count(added.length, "review", "reviews")}`, added);
      if (reviews.length) {
        actions.append(quietButton(added.length ? "Cancel" : "Skip", () => {
          plan.replaceChildren();
          message.textContent = "Nothing was changed.";
        }));
        plan.append(actions);
      }
      return reviews.length ? "Nothing is saved yet." : "There is nothing to add from this file.";
    });
  });

  form.append(
    element("p", { textContent: "Download the template, fill in one row for each restaurant, then choose the file here. You see what will change before anything is saved." }),
    download,
    element("label", {}, "Your filled-in spreadsheet (.xlsx)", file),
    message,
    plan,
    element("div", { className: "actions" }, quietButton("Close", onClose))
  );
  return form;
}

// "/mexican-food/chula-vista" as "Chula Vista list".
function pageName(path) {
  const fixed = { "/": "Home", "/kitchen.html": "Jerberto’s kitchen", "/merch.html": "Merch", "/terms.html": "Terms", "/privacy.html": "Privacy", "/money.html": "How we make money" }[path];
  if (fixed) return fixed;
  const city = /^\/mexican-food\/(.+)$/.exec(path)?.[1];
  if (city) return `${city.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ")} list`;
  return places.find(({ page }) => page === path)?.name ?? path;
}

function countTable(headings, rows) {
  const line = (tag, cells) => element("tr", {}, ...cells.map((cell) => element(tag, { textContent: typeof cell === "number" ? cell.toLocaleString("en-US") : cell })));
  return element("table", {}, element("thead", {}, line("th", headings)), element("tbody", {}, ...rows.map((row) => line("td", row))));
}

async function showVisits() {
  const section = element("section", { className: "visits" }, element("h2", { textContent: "Visitors" }));
  tools.append(section);
  try {
    const { today, last30Days, since, months, pages, sources } = await api("/api/visits", "GET");
    if (!since) return section.append(element("p", { textContent: "Nobody has been counted yet." }));
    const count = ({ visits, views }) => `${visits.toLocaleString("en-US")} ${visits === 1 ? "visit" : "visits"}, ${views.toLocaleString("en-US")} ${views === 1 ? "page" : "pages"} opened`;
    const date = (value, options) => new Date(`${value}T12:00`).toLocaleDateString("en-US", options);
    const month = (value) => date(`${value}-01`, { month: "long", year: "numeric" });
    section.append(
      element("p", {}, element("strong", { textContent: `Last 30 days: ${count(last30Days)}` })),
      element("p", { textContent: `Today: ${count(today)}` }),
      element("p", { textContent: `Counted since ${date(since, { dateStyle: "long" })}. The same person coming back counts again. Your own visits are left out in every browser where you’ve opened this editing page.` }),
      element(
        "details", {}, element("summary", { textContent: "More numbers" }),
        countTable(["Month", "Visits", "Pages opened"], months.map((row) => [month(row.month), row.visits, row.views])),
        countTable([`Where visitors came from, ${month(months[0].month)}`, "Visits"], sources),
        countTable([`Most opened pages, ${month(months[0].month)}`, "Times"], pages.map(([path, views]) => [pageName(path), views]))
      )
    );
  } catch (err) {
    section.append(element("p", { textContent: err.message }));
  }
}

// Removes a finished item, and its section with the last one.
function finish(item) {
  const section = item.closest("section");
  item.remove();
  if (section !== tools && !section.querySelector(".edit-form")) section.remove();
}

function createPlaceChoice(value = "") {
  const choice = element("input", { placeholder: "Start typing its name", value });
  choice.setAttribute("list", "placeNames");
  return choice;
}

function chosenPlace(choice) {
  const place = places.find((candidate) => placeLabel(candidate) === choice.value);
  if (!place) throw new Error("Choose a restaurant from the list that opens as you type.");
  return place;
}

// A photo nobody but Jerberto can see yet, so it needs the password.
async function showWaitingPhoto(id, image, message) {
  try {
    const response = await fetch(`/api/suggestions/${encodeURIComponent(id)}/photo`, { headers: { Authorization: `Bearer ${password}` } });
    if (!response.ok) throw new Error();
    image.src = URL.createObjectURL(await response.blob());
  } catch {
    message.textContent = "The photo could not be loaded. Reload the page to try again.";
  }
}

function createSuggestion(suggestion) {
  const { id, name, area, note, date, photo, placeId } = suggestion;
  const message = element("p");
  message.setAttribute("role", "status");
  const item = element(
    "div",
    { className: "edit-form" },
    element("strong", { textContent: name }),
    element("p", { textContent: area }),
    element("p", { textContent: note }),
    element("p", { textContent: `Sent ${date}` }),
    element("p", {}, mapsLink({ name, address: area }, "maps-link", "Look it up on Google Maps"))
  );
  const actions = element("div", { className: "actions" });
  if (photo) {
    const image = element("img", { className: "waiting-photo", alt: "Photo from a visitor" });
    showWaitingPhoto(id, image, message);
    const listed = places.find((place) => place.id === placeId);
    const choice = createPlaceChoice(listed && placeLabel(listed));
    let replacing = null; // the restaurant whose own photo Jerberto was warned about
    item.append(image, element("label", {}, listed ? "Restaurant" : "Already on the list? Choose it here", choice));
    actions.append(quietButton("Use this photo", () => attempt(item, message, "Saving...", async () => {
      const place = chosenPlace(choice);
      if (place.ownPhoto && replacing !== place.id) {
        replacing = place.id;
        return `This replaces your own photo of ${place.name}. Press “Use this photo” again to do that.`;
      }
      replacePlace(await api(`/api/places/${encodeURIComponent(place.id)}`, "PUT", { ...place, videoUrl: undefined, suggestion: id, usePhoto: true }));
      finish(item);
    })));
  }
  if (!placeId) {
    actions.append(quietButton(photo ? "Add as a new restaurant" : "Add it", () => {
      actions.hidden = true;
      item.append(createPlaceForm({ name, address: area }, {
        extra: { suggestion: id }, visitorPhoto: photo, onClose: () => (actions.hidden = false), onSaved: () => finish(item),
      }));
    }));
  }
  actions.append(
    quietButton("Dismiss", () => attempt(item, message, "Removing...", async () => {
      await api(`/api/suggestions/${encodeURIComponent(id)}`, "DELETE");
      finish(item);
    }))
  );
  item.append(actions, message);
  return item;
}

function createVideo({ id, title, date, url, placeIds }) {
  const message = element("p");
  message.setAttribute("role", "status");
  const possible = placeIds.map((placeId) => places.find((place) => place.id === placeId)).filter(Boolean);
  const choice = createPlaceChoice(possible.length === 1 ? placeLabel(possible[0]) : "");
  const item = element(
    "div",
    { className: "edit-form" },
    element("strong", { textContent: title }),
    element("p", {}, `${date ? `Posted ${date} · ` : ""}`, element("a", { href: url, target: "_blank", rel: "noopener", textContent: "Watch it on YouTube" }))
  );
  if (possible.length > 1) {
    const shortList = element("select", {}, element("option", { value: "", textContent: `Choose from ${possible.length}` }), ...possible.map((place) => element("option", { textContent: placeLabel(place) })));
    shortList.addEventListener("change", () => (choice.value = shortList.value));
    item.append(element("label", {}, "Restaurants that fit the title", shortList));
  }
  item.append(element("label", {}, possible.length > 1 ? "Or any other restaurant" : "Restaurant", choice));
  let replacing = null; // the restaurant whose video Jerberto was warned about
  const actions = element("div", { className: "actions" });
  actions.append(
    quietButton("Use this video", () => attempt(item, message, "Saving...", async () => {
      const place = chosenPlace(choice);
      if (place.videoUrl && replacing !== place.id) {
        replacing = place.id;
        return `This replaces the video that ${place.name} already has. Press “Use this video” again to do that.`;
      }
      replacePlace(await api(`/api/videos/${encodeURIComponent(id)}`, "PUT", { placeId: place.id }));
      finish(item);
    })),
    quietButton("Dismiss", () => attempt(item, message, "Removing...", async () => {
      await api(`/api/videos/${encodeURIComponent(id)}`, "DELETE");
      finish(item);
    }))
  );
  item.append(actions, message);
  return item;
}

function createMatch(review) {
  const { id, name, jerbertoRating, videoUrl } = review;
  const message = element("p");
  message.setAttribute("role", "status");
  const choice = createPlaceChoice();
  const maps = `https://www.google.com/maps/search/?${new URLSearchParams({ api: 1, query: name || "restaurant", query_place_id: id })}`;
  const links = element("p", {}, element("a", { href: maps, target: "_blank", rel: "noopener", textContent: "See which place this is" }));
  if (videoUrl) links.append(" · ", element("a", { href: videoUrl, target: "_blank", rel: "noopener", textContent: "Your video" }));
  const item = element(
    "div",
    { className: "edit-form" },
    element("strong", { textContent: `${name ? `${name}: ` : ""}${jerbertoRating === null ? "Video, no rating" : `Rated ${jerbertoRating}`}` }),
    links,
    element("label", {}, "Restaurant", choice)
  );
  const actions = element("div", { className: "actions" });
  actions.append(
    quietButton("Match", () => attempt(item, message, "Saving...", async () => {
      const place = chosenPlace(choice);
      // Anything already entered for this restaurant is newer, so it stays.
      replacePlace(await api(`/api/places/${encodeURIComponent(place.id)}`, "PUT", {
        ...place, jerbertoRating: place.jerbertoRating ?? jerbertoRating, videoUrl: place.videoUrl ?? videoUrl, oldReview: id,
      }));
      finish(item);
    })),
    quietButton("It isn’t on the list", () => {
      actions.hidden = true;
      item.append(createPlaceForm({ name: name || "", jerbertoRating, videoUrl }, { extra: { oldReview: id }, onClose: () => (actions.hidden = false), onSaved: () => finish(item) }));
    })
  );
  item.append(actions, message);
  return item;
}

const replacePlace = (saved) => replacePlaces([saved]);

function replacePlaces(saved) {
  const ids = new Set(saved.map(({ id }) => id));
  for (const id of ids) {
    openForms.get(id)?.remove();
    openForms.delete(id);
  }
  places = [...places.filter(({ id }) => !ids.has(id)), ...saved];
  updateHiddenFilter(); // before the list is drawn, because it can switch the filter off
  setPlaces(places);
}

// A filter for finding hidden restaurants again. Only there while some are hidden.
const hiddenOnly = element("input", { type: "checkbox" });
const hiddenCount = element("span");
const hiddenFilter = element("label", { className: "check", hidden: true }, hiddenOnly, hiddenCount);
document.querySelector(".filters").append(hiddenFilter);
hiddenOnly.addEventListener("change", filtersChanged);
onlyHidden = () => hiddenOnly.checked;

function updateHiddenFilter() {
  const count = places.filter(({ hidden }) => hidden).length;
  hiddenCount.textContent = `Only hidden places (${count})`;
  hiddenFilter.hidden = !count;
  if (!count) hiddenOnly.checked = false;
}

function createHideButton(place, controls, message) {
  const button = quietButton(place.hidden ? "Show" : "Hide", () => attempt(controls, message, "Saving...", async () => {
    replacePlace(await api(`/api/places/${encodeURIComponent(place.id)}/hidden`, "PUT", { hidden: !place.hidden }));
    document.querySelector(`[data-hide="${place.id}"]`)?.focus({ preventScroll: true }); // the button that was pressed is gone
  }));
  button.dataset.hide = place.id;
  button.setAttribute("aria-label", place.hidden ? `Show ${place.name} to visitors` : `Hide ${place.name} from visitors`);
  return button;
}

function addControls(place, holder) {
  holder.classList.toggle("hidden-place", Boolean(place.hidden));
  const form = openForms.get(place.id);
  const controls = element("div", { className: "edit-controls" });
  if (place.hidden) controls.append(element("strong", { textContent: "Hidden from visitors" }));
  holder.append(controls);
  if (form) return holder.append(form);
  const message = element("p");
  message.setAttribute("role", "status");
  controls.append(quietButton("Edit", () => {
    const close = () => {
      openForms.delete(place.id);
      render();
    };
    openForms.set(place.id, createPlaceForm(place, { onClose: close }));
    render();
  }), createHideButton(place, controls, message), message);
}

function parsePosition(text) {
  if (!text.trim()) return { lat: null, lng: null };
  const match = /^\s*(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!match) throw new Error("The map position should look like 32.7157, -117.1611.");
  return { lat: Number(match[1]), lng: Number(match[2]) };
}

const numberOrNull = ({ value }) => (value === "" ? null : Number(value));

// For a new restaurant, start has no id. extra goes along with the first save.
// visitorPhoto: the suggestion in extra has a photo that can be used.
function createPlaceForm(start, { extra = {}, visitorPhoto = false, onClose, onSaved = onClose }) {
  let place = start || {};
  const name = element("input", { required: true, maxLength: 100, value: place.name || "" });
  const address = element("input", { maxLength: 200, value: place.address || "" });
  const region = element("select", { required: true }, element("option", { value: "", textContent: "Choose a region" }));
  for (const { value } of $("region").options) if (value !== "All") region.append(element("option", { value, textContent: value }));
  region.value = place.region || "";
  const position = element("input", { placeholder: "Not on the map yet", value: place.lat != null ? `${place.lat}, ${place.lng}` : "" });
  const rating = element("input", { type: "number", min: 0, max: 5, step: 0.1, value: place.jerbertoRating ?? "" });
  const burrito = element("input", { type: "number", min: 0, max: 5, step: 0.1, value: place.burritoScore ?? "" });
  const rolledTacos = element("input", { type: "number", min: 0, max: 5, step: 0.1, value: place.rolledTacoScore ?? "" });
  const price = element("input", { type: "number", min: 0.01, max: 200, step: 0.01, placeholder: "18.50", value: place.orderPrice ?? "" });
  const video = element("input", { type: "url", placeholder: "https://", maxLength: 500, value: place.videoUrl || "" });
  const written = element("textarea", { maxLength: 2000, rows: 5, value: place.writtenReview || "" });
  const photo = element("input", { type: "file", accept: "image/*" });
  const usePhoto = element("input", { type: "checkbox", checked: true });
  const removePhoto = element("input", { type: "checkbox" });
  const hidden = element("input", { type: "checkbox", checked: Boolean(place.hidden) });
  const message = element("p");
  message.setAttribute("role", "status");
  const positionLabel = element("label", { textContent: "Map position" });
  position.setAttribute("aria-label", "Map position");
  const form = element(
    "form",
    { className: "edit-form" },
    element("label", {}, "Name", name),
    element("label", {}, "Address", address),
    element("label", {}, "Region", region),
    positionLabel,
    element("div", { className: "position" }, position, quietButton("Pick on the map", () => pick(form, position, message))),
    element("label", {}, "Jerberto’s Rating (0 to 5)", rating),
    element("label", {}, "Carne asada burrito score (0 to 5, optional)", burrito),
    element("label", {}, "Rolled beef tacos score (0 to 5, optional)", rolledTacos),
    element("label", {}, "Price you paid for both, in dollars (optional)", price),
    element("label", {}, "Video link", video),
    element("label", {}, "Written review (visitors press “Read review” to see it)", written),
    element("label", {}, place.ownPhoto ? "New photo (replaces yours)" : place.visitorPhoto ? "Your photo (replaces the visitor’s)" : "Photo (without one, a YouTube video’s picture is used)", photo),
    ...(visitorPhoto ? [element("label", {}, usePhoto, "Use the visitor’s photo")] : []),
    ...(place.ownPhoto || place.visitorPhoto ? [element("label", {}, removePhoto, `Remove ${place.ownPhoto ? "your" : "the visitor’s"} photo`)] : []),
    element("label", {}, hidden, "Hide from visitors, for example if it closed"),
    element("div", { className: "actions" }, element("button", { textContent: "Save" }), quietButton("Cancel", onClose)),
    message
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    attempt(form, message, "Saving...", async () => {
      const details = {
        name: name.value,
        address: address.value,
        region: region.value,
        ...parsePosition(position.value),
        jerbertoRating: numberOrNull(rating),
        burritoScore: numberOrNull(burrito),
        rolledTacoScore: numberOrNull(rolledTacos),
        orderPrice: numberOrNull(price),
        // Left out if it wasn't changed here, because YouTube may have added one since this page was opened.
        ...((!place.id || video.value.trim() !== (place.videoUrl || "")) && { videoUrl: video.value.trim() || null }),
        writtenReview: written.value,
        hidden: hidden.checked,
        ...extra,
        ...(visitorPhoto && extra.suggestion && usePhoto.checked && { usePhoto: true }),
      };
      const jpeg = photo.files[0] && (await shrinkPhoto(photo.files[0]));
      // If only the photo fails, trying again must not add the restaurant twice.
      place = place.id
        ? await api(`/api/places/${encodeURIComponent(place.id)}`, "PUT", details)
        : await api("/api/places", "POST", details);
      extra = {}; // settled, so trying again must not send it twice
      if (!jpeg && removePhoto.checked) place = await api(`/api/photos/${encodeURIComponent(place.id)}`, "DELETE");
      if (jpeg) place = await api(`/api/photos/${encodeURIComponent(place.id)}`, "PUT", jpeg);
      onSaved();
      replacePlace(place);
      $("status").textContent = `Saved ${place.name}.`;
    });
  });
  return form;
}

async function pick(form, position, message) {
  try {
    await openMap();
  } catch (err) {
    message.textContent = err.message;
    return;
  }
  $("status").textContent = "Tap the spot on the map.";
  $("map").classList.add("picking");
  pickPosition = ({ lat, lng }) => {
    position.value = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    stopPicking();
    showMapView(false);
    render();
    form.scrollIntoView({ block: "center" });
  };
}
function stopPicking() {
  pickPosition = null;
  $("map").classList.remove("picking");
}
$("toggleView").addEventListener("click", stopPicking);

showLogin();
