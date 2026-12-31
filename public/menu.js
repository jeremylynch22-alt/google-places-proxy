// The menu at the top of every page. It opens without this; this marks the current page and closes it.

const menu = document.querySelector(".menu");

menu.querySelector(`a[href="${location.pathname}"]`)?.setAttribute("aria-current", "page");

document.addEventListener("click", (event) => {
  if (!menu.contains(event.target) || event.target.closest("a")) menu.open = false;
});

menu.addEventListener("focusout", ({ relatedTarget }) => {
  if (relatedTarget && !menu.contains(relatedTarget)) menu.open = false;
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !menu.open) return;
  menu.open = false;
  menu.querySelector("summary").focus();
});
