// Visitors' accounts and their ratings. Runs after script.js and uses its functions.

let accountsOpen = false;
let user = null; // { username, confirmed, ratings: { restaurant's ID: rating } }

function send(url, method, body) {
  return requestJson(url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  });
}

function setUser(changed) {
  user = changed;
  $("accountButton").hidden = !accountsOpen;
  $("accountButton").textContent = user ? user.username : "Sign in";
  $("accountButton").setAttribute("aria-label", user ? `Your account, ${user.username}` : "Sign in");
  places.forEach(redrawVisitorRating);
}

async function loadUser() {
  const { available, user: current } = await requestJson("/api/account");
  accountsOpen = available;
  setUser(current);
}

// The average and the button on a restaurant's card

createVisitorRating = (place) => {
  const line = element("div", { className: "visitors" });
  line.dataset.visitors = place.id;
  fillVisitorRating(line, place);
  return line;
};

function fillVisitorRating(line, place) {
  const { visitorRating } = place;
  const own = user?.ratings[place.id];
  line.replaceChildren();
  if (visitorRating) {
    const { average, count } = visitorRating;
    line.append(element("span", {}, "Visitors: ", element("strong", { textContent: average.toFixed(1) }), ` (${count} ${count === 1 ? "rating" : "ratings"})`));
  }
  if (accountsOpen) {
    const button = element("button", { type: "button", textContent: own === undefined ? "Rate it" : `You gave it ${own.toFixed(1)}` });
    button.setAttribute("aria-label", own === undefined ? `Rate ${place.name}` : `You gave ${place.name} ${own.toFixed(1)}. Change your rating`);
    button.addEventListener("click", () => (user ? showRate(place) : showSignIn(() => showRate(place))));
    line.append(button);
  }
  line.hidden = !line.children.length;
}

// It can be on the list and in the map's popup.
function redrawVisitorRating(place) {
  document.querySelectorAll(`[data-visitors="${place.id}"]`).forEach((line) => fillVisitorRating(line, place));
}

// Dialogs

function showDialog(title, ...content) {
  document.querySelector(".account-dialog")?.close();
  const close = element("button", { type: "button", textContent: "Close" });
  const dialog = element("dialog", { className: "account-dialog" }, element("div", { className: "video-head" }, element("h2", { textContent: title }), close), ...content);
  dialog.setAttribute("aria-label", title);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector("input")?.focus();
  return dialog;
}

function plainButton(textContent, onClick) {
  const button = element("button", { type: "button", className: "plain", textContent });
  button.addEventListener("click", onClick);
  return button;
}

function field(label, props) {
  const input = element("input", { required: true, ...props });
  return { input, label: element("label", {}, label, input) };
}

function statusLine() {
  const message = element("p");
  message.setAttribute("role", "status");
  return message;
}

// Runs an action once at a time. A text it returns is shown, like an error is.
async function run(holder, message, working, action) {
  const buttons = [...holder.querySelectorAll("button")];
  buttons.forEach((button) => (button.disabled = true));
  message.textContent = working;
  try {
    message.textContent = (await action()) || "";
  } catch (err) {
    message.textContent = err.message;
  }
  buttons.forEach((button) => (button.disabled = false));
}

function createForm(fields, buttonText, working, action, ...others) {
  const message = statusLine();
  const form = element(
    "form",
    {},
    ...fields,
    element("div", { className: "actions" }, element("button", { className: "main", textContent: buttonText }), ...others),
    message
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(form, message, working, action);
  });
  return form;
}

// next: what to do once signed in, such as rating the restaurant the visitor pressed.
function showSignIn(next) {
  const login = field("Username or email address", { autocomplete: "username", maxLength: 254, autocapitalize: "none", spellcheck: false });
  const password = field("Password", { type: "password", autocomplete: "current-password", maxLength: 128 });
  const signIn = async () => {
    const data = await send("/api/session", "POST", { login: login.input.value, password: password.input.value });
    dialog.close();
    setUser(data.user);
    next?.();
  };
  const dialog = showDialog(
    "Sign in",
    element("p", {}, next ? "Sign in to rate restaurants." : "Welcome back!"),
    createForm([login.label, password.label], "Sign in", "Signing in...", signIn, plainButton("Forgot your password?", showReset)),
    plainButton("New here? Create an account", () => showSignUp(next))
  );
}

function showSignUp(next) {
  const username = field("Username", { autocomplete: "username", minLength: 3, maxLength: 20, autocapitalize: "none", spellcheck: false });
  const email = field("Email address", { type: "email", autocomplete: "email", maxLength: 254 });
  const password = field("Password (at least 8 characters)", { type: "password", autocomplete: "new-password", minLength: 8, maxLength: 128 });
  const legal = element("p", { className: "hint" }, "By creating an account, you confirm that you’re at least 13 and agree to the ");
  legal.append(element("a", { href: "terms.html#accounts", target: "_blank", textContent: "terms" }), " and ", element("a", { href: "privacy.html", target: "_blank", textContent: "privacy policy" }), ".");
  const signUp = async () => {
    const data = await send("/api/account", "POST", { username: username.input.value, email: email.input.value, password: password.input.value });
    setUser(data.user);
    showConfirm();
  };
  showDialog(
    "Create an account",
    createForm([username.label, email.label, password.label, legal], "Create account", "Creating your account...", signUp),
    plainButton("Already have one? Sign in", () => showSignIn(next))
  );
}

function showReset() {
  const email = field("Email address", { type: "email", autocomplete: "email", maxLength: 254 });
  showDialog(
    "Reset your password",
    element("p", { textContent: "We’ll email you a link to choose a new one." }),
    createForm([email.label], "Send the link", "Sending...", async () => {
      await send("/api/account/reset", "POST", { email: email.input.value });
      return "If there’s an account with that address, the link is on its way. Check your spam folder too.";
    })
  );
}

function showConfirm() {
  const message = statusLine();
  const actions = element("div", { className: "actions" });
  const check = element("button", { type: "button", className: "main", textContent: "I’ve confirmed it" });
  check.addEventListener("click", () => run(actions, message, "Checking...", async () => {
    await loadUser();
    if (user && !user.confirmed) return "Not confirmed yet. Open the link in the email, then try again.";
    dialog.close();
  }));
  actions.append(check, plainButton("Send it again", () => run(actions, message, "Sending...", async () => {
    await send("/api/account/confirmation", "POST");
    return "Sent. Check your spam folder too.";
  })), plainButton("Sign out or delete the account", showAccount));
  const dialog = showDialog(
    "Confirm your email",
    element("p", { textContent: "We emailed you a link. Open it, and you can start rating. If you don’t see the email, check your spam folder." }),
    actions,
    message
  );
}

function showRate(place) {
  if (!user) return showSignIn(() => showRate(place)); // signed out meanwhile
  if (!user.confirmed) return showConfirm();
  const own = user.ratings[place.id];
  const rating = field("Your rating, from 0 to 5", { type: "number", inputMode: "decimal", min: 0, max: 5, step: 0.1, value: own ?? "", placeholder: "For example 4.5" });
  const rule = element("p", { id: "ratingRule" }, "Rate just the food, whatever you ordered. ", element("a", { href: "ratings.html", target: "_blank", textContent: "How ratings work" }));
  rating.input.setAttribute("aria-describedby", rule.id);
  const save = async (value) => {
    let visitorRating;
    try {
      ({ visitorRating } = await send(`/api/places/${encodeURIComponent(place.id)}/rating`, "PUT", { rating: value }));
    } catch (err) {
      loadUser().catch(() => {}); // the session may have ended
      throw err;
    }
    if (value === null) delete user.ratings[place.id];
    else user.ratings[place.id] = value;
    // The list may have been loaded again while the dialog was open.
    const current = places.find(({ id }) => id === place.id) || place;
    const wasFavorite = isFavorite(current);
    current.visitorRating = visitorRating;
    redrawVisitorRating(current);
    if (wasFavorite || isFavorite(current)) render(); // it may belong in another section now
    dialog.close();
    document.querySelector(`[data-visitors="${place.id}"] button`)?.focus({ preventScroll: true });
  };
  const form = createForm([rating.label], "Save", "Saving...", () => save(Number(rating.input.value)));
  if (own !== undefined) {
    form.querySelector(".actions").append(plainButton("Remove my rating", () => run(form, form.lastElementChild, "Removing...", () => save(null))));
  }
  const dialog = showDialog(`Rate ${place.name}`, rule, form);
}

function showAccount() {
  const count = Object.keys(user.ratings).length;
  const message = statusLine();
  const actions = element("div", { className: "actions" });
  const signOut = element("button", { type: "button", className: "main", textContent: "Sign out" });
  signOut.addEventListener("click", () => run(actions, message, "Signing out...", async () => {
    await send("/api/session", "DELETE");
    setUser(null);
    dialog.close();
  }));
  let sure = false;
  const remove = plainButton("Delete my account", () => run(actions, message, sure ? "Deleting..." : "", async () => {
    if (!sure) {
      sure = true;
      remove.textContent = "Yes, delete it";
      return "This deletes your account and all your ratings for good.";
    }
    await send("/api/account", "DELETE");
    dialog.close();
    await loadUser();
    // The averages without this visitor's ratings
    const current = new Map((await requestJson("/api/places")).places.map((place) => [place.id, place]));
    places.forEach((place) => {
      place.visitorRating = current.get(place.id)?.visitorRating;
      redrawVisitorRating(place);
    });
    render();
  }));
  actions.append(signOut, remove);
  const dialog = showDialog(user.username, element("p", { textContent: count ? `You’ve rated ${count} ${count === 1 ? "restaurant" : "restaurants"}.` : "You haven’t rated a restaurant yet." }), actions, message);
}

$("accountButton").addEventListener("click", () => {
  if (!user) showSignIn();
  else if (!user.confirmed) showConfirm();
  else showAccount();
});

loadUser().catch(() => {}); // the list works without accounts
