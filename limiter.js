// Counts events per hour, in memory only.
function createLimiter({ perVisitor, total, now = Date.now }) {
  let hour = null;
  let all = 0;
  const counts = new Map();

  function startHour() {
    const current = Math.floor(now() / 3_600_000);
    if (current === hour) return;
    hour = current;
    all = 0;
    counts.clear();
  }

  return {
    isFull(visitor) {
      startHour();
      return all >= total || (counts.get(visitor) || 0) >= perVisitor;
    },
    add(visitor) {
      startHour();
      all++;
      counts.set(visitor, (counts.get(visitor) || 0) + 1);
    },
  };
}

module.exports = { createLimiter };
