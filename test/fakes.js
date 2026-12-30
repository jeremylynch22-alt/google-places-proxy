// An in-memory stand-in for Firestore.
function fakeDb(data = {}) {
  let created = 0;
  const ref = (name, id) => ({
    id,
    get: async () => snapshot(name, id),
    set: async (value, { merge } = {}) => {
      data[name] ??= {};
      data[name][id] = structuredClone(merge ? { ...data[name][id], ...value } : value);
    },
    delete: async () => {
      delete data[name]?.[id];
    },
  });
  const snapshot = (name, id) => ({
    id,
    exists: data[name]?.[id] !== undefined,
    data: () => structuredClone(data[name][id]),
  });
  return {
    data,
    fail: false,
    batch() {
      const steps = [];
      return {
        set: (target, ...args) => steps.push(() => target.set(...args)),
        delete: (target) => steps.push(() => target.delete()),
        commit: async () => {
          for (const step of steps) await step();
        },
      };
    },
    collection(name) {
      const ids = () => Object.keys(data[name] || {});
      return {
        doc: (id = `new-${++created}`) => ref(name, id),
        get: async () => {
          if (this.fail) throw new Error("Firestore is away");
          return { docs: ids().map((id) => snapshot(name, id)) };
        },
        count: () => ({ get: async () => ({ data: () => ({ count: ids().length }) }) }),
      };
    },
  };
}

module.exports = { fakeDb };
