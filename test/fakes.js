const crypto = require("node:crypto");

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
    create: async (value) => {
      if (data[name]?.[id]) throw Object.assign(new Error("Already exists"), { code: 6 });
      await ref(name, id).set(value);
    },
    update: async (value) => ref(name, id).set(value, { merge: true }),
    delete: async () => {
      delete data[name]?.[id];
    },
  });
  const snapshot = (name, id) => ({
    id,
    exists: data[name]?.[id] !== undefined,
    data: () => structuredClone(data[name]?.[id]),
  });
  return {
    data,
    fail: false,
    batch() {
      const steps = [];
      return {
        set: (target, ...args) => steps.push(() => target.set(...args)),
        create: (target, ...args) => steps.push(() => target.create(...args)),
        update: (target, ...args) => steps.push(() => target.update(...args)),
        delete: (target) => steps.push(() => target.delete()),
        commit: async () => {
          for (const step of steps) await step();
        },
      };
    },
    async runTransaction(action) {
      const batch = this.batch();
      const result = await action({ ...batch, getAll: (...refs) => Promise.all(refs.map((target) => target.get())) });
      await batch.commit();
      return result;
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

// A stand-in for Firebase Authentication: the Admin SDK (auth) and the web service that checks
// passwords and sends emails (fetch). Tokens and session cookies are just the user's ID.
function fakeAuth() {
  const users = new Map();
  const emails = [];
  const fail = (code) => {
    throw Object.assign(new Error(code), { code });
  };
  const find = (uid) => users.get(uid) || fail("auth/user-not-found");
  const auth = {
    async createUser({ email, password }) {
      if ([...users.values()].some((user) => user.email === email)) fail("auth/email-already-exists");
      const uid = crypto.randomUUID();
      users.set(uid, { uid, email, password, emailVerified: false });
      return { uid };
    },
    getUser: async (uid) => find(uid),
    deleteUser: async (uid) => void users.delete(uid),
    createCustomToken: async (uid) => uid,
    createSessionCookie: async (idToken) => idToken,
    async verifySessionCookie(cookie) {
      const { uid, emailVerified } = users.get(cookie) || fail("auth/argument-error");
      return { uid, email_verified: emailVerified };
    },
  };
  async function fetch(url, { body }) {
    const action = /accounts:(\w+)\?key=web-key$/.exec(url)[1];
    const { email, password, token, idToken, requestType } = JSON.parse(body);
    const answer = (data, status = 200) => new Response(JSON.stringify(data), { status });
    const user = [...users.values()].find((candidate) => candidate.email === email);
    if (action === "signInWithPassword") {
      return user?.password === password ? answer({ idToken: user.uid }) : answer({ error: { message: "INVALID_LOGIN_CREDENTIALS" } }, 400);
    }
    if (action === "signInWithCustomToken") return answer({ idToken: token });
    if (requestType === "PASSWORD_RESET" && !user) return answer({ error: { message: "EMAIL_NOT_FOUND" } }, 400);
    emails.push([requestType, email ?? find(idToken).email]);
    return answer({});
  }
  return { auth, fetch, users, emails };
}

module.exports = { fakeAuth, fakeDb };
