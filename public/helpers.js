// Used by the home page (script.js, edit.js) and by Jerberto's phone page (review.js).

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The server answered ${response.status}.`);
  return data;
}

const PHOTO_SIZE = 1000; // pixels, longest side
const MAX_PHOTO_BYTES = 600_000;

// A smaller JPEG, which also leaves out the location a phone stores in its photos.
async function shrinkPhoto(file) {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("That photo can't be opened here. Try a JPEG or PNG.");
  });
  const scale = Math.min(1, PHOTO_SIZE / Math.max(picture.width, picture.height));
  const canvas = element("canvas", { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
  const context = canvas.getContext("2d");
  context.fillStyle = "#FFF6E8"; // behind transparent pictures
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  let jpeg;
  for (const quality of [0.8, 0.6, 0.4]) {
    jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (jpeg && jpeg.size <= MAX_PHOTO_BYTES) return jpeg;
  }
  throw new Error("That photo can't be made small enough. Try another one.");
}
