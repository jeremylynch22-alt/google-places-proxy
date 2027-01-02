// Used by the page in the browser and by pages.js on the server.

// Kilometers in a straight line, good enough within the county.
function distance(a, b) {
  return Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 93);
}

function milesText(kilometers) {
  const miles = kilometers / 1.609;
  if (miles < 0.1) return "Under 0.1 mi";
  return `${miles < 9.95 ? miles.toFixed(1) : Math.round(miles).toLocaleString("en-US")} mi`;
}

if (typeof module !== "undefined") module.exports = { distance, milesText };
