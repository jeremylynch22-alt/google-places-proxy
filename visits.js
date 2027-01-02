// Counts visits and page views, for Jerberto and the site's sponsors. Only totals are kept, nothing
// about who visited: no cookies, IP addresses or IDs.
//   visits/{2026-12}: { days: { "2026-12-31": { visits, views } }, pages: { path: views },
//     sources: { "Google": visits } }
// A visit is a page someone opened from anywhere but this site.
// Totals wait in memory for up to a minute, so a busy day doesn't use up Firestore's free writes.

const SAVE_EVERY = 60_000;
const DAY = 86_400_000;
const ROBOTS = /bot|crawl|spider|slurp|headless|lighthouse|preview|externalhit/i;

// The first rule that fits the address someone came from counts.
const SOURCES = [
  [/^$/, "Typed in, saved or unknown"],
  [/(^|\.)google\./, "Google"],
  [/(^|\.)bing\.com$/, "Bing"],
  [/(^|\.)duckduckgo\.com$/, "DuckDuckGo"],
  [/(^|\.)yahoo\.com$/, "Yahoo"],
  [/(^|\.)(chatgpt\.com|claude\.ai|perplexity\.ai)$/, "AI assistants"],
  [/(^|\.)instagram\.com$/, "Instagram"],
  [/(^|\.)(youtube\.com|youtu\.be)$/, "YouTube"],
  [/(^|\.)(facebook\.com|fb\.com)$/, "Facebook"],
  [/(^|\.)tiktok\.com$/, "TikTok"],
  [/(^|\.)reddit\.com$/, "Reddit"],
  [/^/, "Other sites"],
];

const californiaDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
const empty = () => ({ days: {}, pages: {}, sources: {} });
const mostFirst = (counts) => Object.entries(counts).sort(([, a], [, b]) => b - a);

function addTo(total, { days, pages, sources }) {
  for (const [day, { visits, views }] of Object.entries(days)) {
    total.days[day] ??= { visits: 0, views: 0 };
    total.days[day].visits += visits;
    total.days[day].views += views;
  }
  for (const [page, views] of Object.entries(pages)) total.pages[page] = (total.pages[page] || 0) + views;
  for (const [source, visits] of Object.entries(sources)) total.sources[source] = (total.sources[source] || 0) + visits;
  return total;
}

function sumDays(days) {
  return days.reduce((sum, { visits, views }) => ({ visits: sum.visits + visits, views: sum.views + views }), { visits: 0, views: 0 });
}

function createVisits({ db, now = Date.now }) {
  let waiting = new Map(); // month -> totals not saved yet
  let timer = null;

  const dateOf = (time) => californiaDate.format(time);

  function wait(month, totals) {
    waiting.set(month, addTo(waiting.get(month) || empty(), totals));
    timer ??= setTimeout(() => save().catch((err) => console.error("Visits could not be saved yet:", err)), SAVE_EVERY).unref();
  }

  async function save() {
    clearTimeout(timer);
    timer = null;
    const saving = waiting;
    waiting = new Map();
    let failure = null;
    for (const [month, totals] of saving) {
      const doc = db.collection("visits").doc(month);
      try {
        await db.runTransaction(async (transaction) => {
          const [before] = await transaction.getAll(doc);
          transaction.set(doc, addTo({ ...empty(), ...before.data() }, totals));
        });
      } catch (err) {
        wait(month, totals); // try again in a minute
        failure = err;
      }
    }
    if (failure) throw failure;
  }

  return {
    save,

    // from: the site someone came from, or "" if the browser didn't say. null for this site.
    add(page, from) {
      const day = dateOf(now());
      const visits = from === null ? 0 : 1;
      wait(day.slice(0, 7), {
        days: { [day]: { visits, views: 1 } },
        pages: { [page]: 1 },
        sources: visits ? { [SOURCES.find(([sites]) => sites.test(from))[1]]: 1 } : {},
      });
    },

    // The 7 days up to yesterday and the 7 before those, and every page and source since counting began.
    async summary() {
      await save();
      const { docs } = await db.collection("visits").get();
      const all = docs.reduce((total, doc) => addTo(total, { ...empty(), ...doc.data() }), empty());
      const week = (daysAgo) => {
        const dates = Array.from({ length: 7 }, (_, i) => dateOf(now() - (daysAgo + 6 - i) * DAY));
        return { from: dates[0], to: dates[6], ...sumDays(dates.map((day) => all.days[day]).filter(Boolean)) };
      };
      return { since: Object.keys(all.days).sort()[0] ?? null, lastWeek: week(1), weekBefore: week(8), pages: all.pages, sources: all.sources };
    },

    // The newest month comes first. pages and sources are that month's.
    async report() {
      await save();
      const { docs } = await db.collection("visits").get();
      const months = docs.map((doc) => ({ month: doc.id, ...doc.data() })).sort((a, b) => b.month.localeCompare(a.month));
      const days = Object.assign({}, ...months.map((month) => month.days));
      const today = dateOf(now());
      const start = dateOf(now() - 29 * DAY);
      return {
        today: sumDays(days[today] ? [days[today]] : []),
        last30Days: sumDays(Object.entries(days).filter(([day]) => day >= start).map(([, counts]) => counts)),
        since: Object.keys(days).sort()[0] ?? null,
        months: months.map(({ month, days: inMonth }) => ({ month, ...sumDays(Object.values(inMonth)) })),
        pages: mostFirst(months[0]?.pages || {}).slice(0, 10),
        sources: mostFirst(months[0]?.sources || {}),
      };
    },
  };
}

const isRobot = (userAgent) => !userAgent || ROBOTS.test(userAgent);

module.exports = { createVisits, isRobot };
