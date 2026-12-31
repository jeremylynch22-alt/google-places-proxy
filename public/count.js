// Tells the server that a page was opened, and which site the visitor came from. No cookies, and
// nothing that says who it is. See visits.js.

function countView() {
  let isJerberto = new URLSearchParams(location.search).get("edit") === "1";
  try {
    isJerberto ||= localStorage.getItem("jerberto") !== null; // set by edit.js, only in Jerberto's own browsers
  } catch {} // the browser blocks storage
  const [opened] = performance.getEntriesByType("navigation");
  if (isJerberto || (opened && opened.type !== "navigate")) return; // going back or reloading isn't a new view

  fetch("/api/visits", {
    method: "POST",
    credentials: "omit", // leaves out the sign-in cookie
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: location.pathname, from: document.referrer && new URL(document.referrer).hostname }),
  }).catch(() => {});
}

// Some browsers open a page in the background before anyone asks for it.
if (document.prerendering) document.addEventListener("prerenderingchange", countView, { once: true });
else countView();
