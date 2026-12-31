// On phones and tablets, a restaurant's map link says "Directions" and asks which map app to use.
// On computers it stays a plain Google Maps link. All plain links, so nothing here costs money.

const MAP_APPS = ["Google Maps", "Apple Maps", "Waze"];

// place: { name, address, lat, lng }. lat and lng can be missing.
function directionsUrl(app, { name, address, lat, lng }, userAgent = "") {
  const nameAndAddress = encodeURIComponent(`${name}, ${address || "San Diego County"}`);
  if (app === "Google Maps") return `https://www.google.com/maps/dir/?api=1&destination=${nameAndAddress}`;
  // The other two find a street address best without the name. Some places only have an area.
  const destination = /\d/.test(address) ? encodeURIComponent(address) : nameAndAddress;
  if (app === "Waze") {
    return `https://waze.com/ul?q=${destination}${lat && lng ? `&ll=${lat},${lng}` : ""}&navigate=yes`;
  }
  // Apple's current links need iOS 18.4. Safari on an iPad only gives its own version, which is the same number.
  const [, major, minor] = /(?:Version\/|OS )(\d+)[._](\d+)/.exec(userAgent) || [];
  const isOld = major < 18 || (major === "18" && minor < 4);
  return isOld ? `https://maps.apple.com/?daddr=${destination}` : `https://maps.apple.com/directions?destination=${destination}`;
}

// "apple", "other" or null for a computer.
function mobileKind({ userAgent, maxTouchPoints }, touchOnly) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return "apple";
  if (/Macintosh/.test(userAgent)) return maxTouchPoints > 1 ? "apple" : null; // iPads say they are Macs, which have no touch screen
  return /Android/.test(userAgent) || touchOnly ? "other" : null;
}

if (typeof module !== "undefined") module.exports = { directionsUrl, mobileKind };

const mobile = typeof document === "undefined" ? null
  : mobileKind(navigator, matchMedia("(hover: none) and (pointer: coarse)").matches);

// Puts the place on its link and, on a phone, changes the words.
function setUpDirections(link, place) {
  if (!mobile) return link;
  for (const key of ["name", "address", "lat", "lng"]) link.dataset[key] = place[key] ?? "";
  link.classList.add("directions");
  link.textContent = "Directions";
  link.setAttribute("aria-label", `Directions to ${place.name}`);
  return link;
}

if (mobile) {
  const apps = MAP_APPS.filter((app) => app !== "Apple Maps" || mobile === "apple");
  const make = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  // The pick stays in this browser. Private windows may block storage, so it's also kept here.
  let picked = null;
  try {
    picked = localStorage.getItem("mapApp");
  } catch {}
  const pick = (app) => {
    picked = app;
    try {
      if (app) localStorage.setItem("mapApp", app);
      else localStorage.removeItem("mapApp");
    } catch {}
  };

  // Shown under the app that opens, so it's there when the visitor comes back.
  const note = make("div", { className: "map-app-note", hidden: true });
  note.setAttribute("role", "status");
  document.body.append(note);
  const showNote = (app, place) => {
    const change = make("button", { type: "button", textContent: "Change" });
    change.setAttribute("aria-label", "Change map app");
    change.addEventListener("click", () => showMenu(place));
    const close = make("button", { type: "button", textContent: "Close" });
    close.addEventListener("click", () => (note.hidden = true));
    note.replaceChildren(make("span", { textContent: `Directions open in ${app}.` }), change, close);
    note.hidden = false;
  };

  const showMenu = (place) => {
    note.hidden = true;
    const close = make("button", { type: "button", textContent: "Close" });
    const remember = make("input", { type: "checkbox", checked: true });
    const links = apps.map((app) => {
      const link = make("a", { href: directionsUrl(app, place, navigator.userAgent), target: "_blank", rel: "noopener", textContent: app });
      link.addEventListener("click", () => {
        pick(remember.checked ? app : null);
        if (remember.checked) showNote(app, place);
        setTimeout(() => dialog.close()); // after the link has opened
      });
      return link;
    });
    const dialog = make(
      "dialog",
      { className: "account-dialog map-apps" },
      make("div", { className: "video-head" }, make("h2", { textContent: "Get directions" }), close),
      make("p", { textContent: `${place.name}${place.address ? `, ${place.address}` : ""}` }),
      ...links,
      make("label", {}, remember, "Use the same app next time")
    );
    dialog.setAttribute("aria-label", `Directions to ${place.name}`);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => event.target === dialog && dialog.close()); // the backdrop
    dialog.addEventListener("close", () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
  };

  document.addEventListener("click", (event) => {
    const link = event.target.closest?.("a.directions");
    if (!link) return;
    const place = { ...link.dataset };
    if (!apps.includes(picked)) {
      event.preventDefault();
      return showMenu(place);
    }
    link.href = directionsUrl(picked, place, navigator.userAgent); // then the browser follows it
    showNote(picked, place);
  });

  // The links that came with the page.
  for (const link of document.querySelectorAll(".maps-link[data-name]")) setUpDirections(link, link.dataset);
}
