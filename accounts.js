// Visitors' accounts. Firebase Authentication keeps their email addresses and passwords and sends
// the emails. The browser only talks to this server, which gives it a session cookie.
//   users/{Firebase user ID}: { username, date, ratings: { restaurant's ID: 0 to 5 } }
//   usernames/{username in lowercase}: { uid }, so no two people have the same one

const SESSION_LENGTH = 14 * 24 * 60 * 60 * 1000; // the longest Firebase allows

// A problem the visitor can solve, unlike other errors.
class AccountError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function createAccounts({ auth, db, guide, apiKey, fetch = globalThis.fetch }) {
  const users = db.collection("users");
  const usernames = db.collection("usernames");
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST; // for local tests
  const base = `${emulator ? `http://${emulator}/` : "https://"}identitytoolkit.googleapis.com/v1/accounts:`;

  // What the Admin SDK can't do: check passwords and send emails.
  async function firebase(action, body) {
    const response = await fetch(`${base}${action}?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    const code = String(data.error?.message || response.status).split(" ")[0];
    throw Object.assign(new Error(`Firebase ${action}: ${data.error?.message || response.status}`), { code });
  }

  async function passwordToken(email, password) {
    try {
      return (await firebase("signInWithPassword", { email, password, returnSecureToken: true })).idToken;
    } catch (err) {
      if (["INVALID_LOGIN_CREDENTIALS", "EMAIL_NOT_FOUND", "INVALID_PASSWORD", "INVALID_EMAIL"].includes(err.code)) return null;
      if (err.code === "USER_DISABLED") throw new AccountError("This account is blocked. Email admin@jerbertos.com if that’s a mistake.", 403);
      if (err.code === "TOO_MANY_ATTEMPTS_TRY_LATER") throw new AccountError("Too many tries. Please wait a while, or reset your password.", 429);
      throw err;
    }
  }

  const createSession = (idToken) => auth.createSessionCookie(idToken, { expiresIn: SESSION_LENGTH });
  const sendConfirmation = (idToken) => firebase("sendOobCode", { requestType: "VERIFY_EMAIL", idToken });
  const usernameTaken = () => new AccountError("That username is taken. Please choose another one.", 409);

  return {
    count: async () => (await users.count().get()).data().count,

    // Returns the session cookie.
    async signUp({ username, email, password }) {
      const name = usernames.doc(username.toLowerCase());
      if ((await name.get()).exists) throw usernameTaken();
      let uid;
      try {
        ({ uid } = await auth.createUser({ email, password }));
      } catch (err) {
        if (err.code === "auth/email-already-exists") throw new AccountError("There’s already an account with that email address. Try signing in.", 409);
        if (err.code === "auth/invalid-email") throw new AccountError("That email address doesn’t look right.");
        if (err.code === "auth/invalid-password") throw new AccountError("Please choose a stronger password.");
        throw err;
      }
      let idToken;
      let session;
      let claimed = false;
      try {
        const batch = db.batch();
        batch.create(name, { uid }); // fails if someone else just took it
        batch.create(users.doc(uid), { username, date: new Date().toISOString().slice(0, 10), ratings: {} });
        await batch.commit();
        claimed = true;
        idToken = await passwordToken(email, password);
        if (!idToken) throw new Error("The new account could not sign in");
        session = await createSession(idToken);
      } catch (err) {
        // Leave nothing behind, so the visitor can try again with the same details.
        await auth.deleteUser(uid);
        if (claimed) await Promise.all([name.delete(), users.doc(uid).delete()]);
        throw !claimed && err.code === 6 ? usernameTaken() : err; // 6: already exists
      }
      // The account works without it, and the visitor can ask for another one.
      await sendConfirmation(idToken).catch((err) => console.error("Confirmation email:", err));
      return session;
    },

    // login is a username or an email address. Returns the session cookie, or null if anything is wrong.
    async signIn(login, password) {
      let email = login;
      if (!login.includes("@")) {
        if (!/^[\w-]+$/.test(login)) return null;
        const name = await usernames.doc(login.toLowerCase()).get();
        if (!name.exists) return null;
        try {
          ({ email } = await auth.getUser(name.data().uid));
        } catch (err) {
          if (err.code === "auth/user-not-found") return null; // deleted in the Firebase console
          throw err;
        }
      }
      const idToken = await passwordToken(email, password);
      return idToken && createSession(idToken);
    },

    // Who a session cookie belongs to, or null.
    async user(session) {
      let claims;
      try {
        claims = await auth.verifySessionCookie(session, true); // also notices blocked accounts and new passwords
      } catch (err) {
        if (/^auth\/(session-cookie-|user-|argument-error)/.test(err.code)) return null;
        throw err;
      }
      const { uid, email_verified: confirmedThen } = claims;
      const saved = await users.doc(uid).get();
      if (!saved.exists) return null;
      const { username, ratings } = saved.data();
      return { uid, username, ratings, confirmed: confirmedThen || (await auth.getUser(uid)).emailVerified };
    },

    async resendConfirmation(uid) {
      const token = await auth.createCustomToken(uid);
      const { idToken } = await firebase("signInWithCustomToken", { token, returnSecureToken: true });
      await sendConfirmation(idToken);
    },

    // Says nothing about whether there is such an account.
    async resetPassword(email) {
      try {
        await firebase("sendOobCode", { requestType: "PASSWORD_RESET", email });
      } catch (err) {
        if (!["EMAIL_NOT_FOUND", "INVALID_EMAIL", "USER_DISABLED"].includes(err.code)) throw err;
      }
    },

    async remove({ uid, username, ratings }) {
      for (const id of Object.keys(ratings)) await guide.rate(uid, id, null);
      await auth.deleteUser(uid);
      const batch = db.batch();
      batch.delete(users.doc(uid));
      batch.delete(usernames.doc(username.toLowerCase()));
      await batch.commit();
    },
  };
}

module.exports = { AccountError, SESSION_LENGTH, createAccounts };
