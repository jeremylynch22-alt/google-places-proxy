// Reviews from a spreadsheet, for the editing page (edit.js) and the tests. An .xlsx file is a ZIP file
// with XML inside. This reads and writes just enough of that for a list of reviews.
// scripts/build-review-template.py makes review-template.xlsx, which has the same headings as below.

// In the browser, shared.js has already defined these.
const { isReviewed: hasReview, simplify: simplifyText } = typeof module === "undefined" ? { isReviewed, simplify } : require("./shared");

const SCORE = { max: 5, digits: 1, hint: "a number from 0 to 5, such as 4 or 4.5" };
const REVIEW_COLUMNS = [
  { field: "jerbertoRating", heading: "Jerberto's Rating", label: "rating", number: SCORE },
  { field: "burritoScore", heading: "Burrito score", label: "burrito", number: SCORE },
  { field: "rolledTacoScore", heading: "Rolled taco score", label: "rolled tacos", number: SCORE },
  { field: "orderPrice", heading: "Price for both", label: "price", number: { max: 200, digits: 2, above: 0, hint: "an amount up to 200 dollars, such as 18.50" } },
  { field: "writtenReview", heading: "Written review", label: "written review", maxLength: 2000 },
  { field: "videoUrl", heading: "Video link", label: "video", maxLength: 500, isLink: true },
];

const NOT_XLSX = "That isn’t an Excel file (.xlsx). In Google Sheets, use File, Download, Microsoft Excel. In Numbers, use File, Export To, Excel.";

// ZIP files

async function inflate(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
}

// Returns a Map from each file's path to its bytes.
async function unzip(buffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error(NOT_XLSX);
  const files = new Map();
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
    const local = view.getUint32(at + 42, true);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const bytes = new Uint8Array(buffer, start, size);
    files.set(name, method === 8 ? await inflate(bytes) : bytes);
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

// Without compression, which keeps it short.
function zip(files) {
  const parts = [];
  const directory = [];
  let offset = 0;
  const header = (signature, before, fields) => {
    const view = new DataView(new ArrayBuffer(4 + before.length * 2 + fields.reduce((sum, [size]) => sum + size, 0)));
    let at = 4;
    view.setUint32(0, signature, true);
    for (const [size, value] of [...before.map((number) => [2, number]), ...fields]) {
      if (size === 2) view.setUint16(at, value, true);
      else view.setUint32(at, value, true);
      at += size;
    }
    return new Uint8Array(view.buffer);
  };
  for (const [path, bytes] of files) {
    const name = new TextEncoder().encode(path);
    // Flags (UTF-8 names), method (none), time, date (January 1, 1980), checksum, both sizes, lengths of the name and the extra field
    const shared = [[2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc32(bytes)], [4, bytes.length], [4, bytes.length], [2, name.length], [2, 0]];
    const local = header(0x04034b50, [20], shared);
    directory.push(header(0x02014b50, [20, 20], [...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
    parts.push(local, name, bytes);
    offset += local.length + name.length + bytes.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  const end = header(0x06054b50, [0, 0, files.size, files.size], [[4, size], [4, offset], [2, 0]]);
  return new Blob([...parts, ...directory, end], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// The template, with the restaurants that are in the guide now

const escapeXml = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const labelOf = ({ name, address }) => (address ? `${name}, ${address}` : name);

const isOnSite = (place) => hasReview(place) || Boolean(place.orderPrice);

async function fillTemplate(template, places) {
  const files = await unzip(template);
  const edit = (path, change) => files.set(path, new TextEncoder().encode(change(new TextDecoder().decode(files.get(path)))));
  const listed = places.filter(({ hidden }) => !hidden).sort((a, b) => a.name.localeCompare(b.name) || labelOf(a).localeCompare(labelOf(b)));
  const last = listed.length + 1;
  edit("xl/worksheets/sheet3.xml", (xml) => {
    const style = (cell) => new RegExp(`<c r="${cell}" s="(\\d+)"`).exec(xml)[1];
    const [nameStyle, reviewedStyle] = [style("A2"), style("B2")];
    const cell = (at, s, text) => `<c r="${at}" s="${s}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`;
    const rows = listed.map((place, index) => {
      const row = index + 2;
      return `<row r="${row}">${cell(`A${row}`, nameStyle, labelOf(place))}${isOnSite(place) ? cell(`B${row}`, reviewedStyle, "Yes") : ""}</row>`;
    });
    return xml.replace(/<row r="2".*?<\/row>/s, () => rows.join("")).replace(/<dimension ref="[^"]*"/, `<dimension ref="A1:B${last}"`);
  });
  edit("xl/worksheets/sheet1.xml", (xml) => xml.replace("Restaurants!$A$2:$A$2000", () => `Restaurants!$A$2:$A$${last}`));
  return zip(files);
}

// Reading

const columnNumber = (letters) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

// Every sheet as a list of rows: { number, cells }, where cells holds text and numbers by column.
async function readSheets(buffer) {
  const files = await unzip(buffer);
  const open = (path) => {
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(files.get(path)), "application/xml");
    if (xml.querySelector("parsererror")) throw new Error("That spreadsheet can’t be read. Save it again as an Excel file (.xlsx) and try once more.");
    return xml;
  };
  const all = (node, tag) => [...node.getElementsByTagNameNS("*", tag)]; // some programs put a prefix before the names
  const textOf = (node) => all(node, "t").filter((part) => part.parentNode.localName !== "rPh").map((part) => part.textContent).join("")
    .replace(/_x([\dA-Fa-f]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
  if (!files.has("xl/workbook.xml")) throw new Error(NOT_XLSX);

  const links = all(open("xl/_rels/workbook.xml.rels"), "Relationship").map((link) => ({
    id: link.getAttribute("Id"), type: link.getAttribute("Type"), path: new URL(link.getAttribute("Target"), "https://file/xl/").pathname.slice(1),
  }));
  const strings = links.find(({ type, path }) => type.endsWith("/sharedStrings") && files.has(path));
  const shared = strings ? all(open(strings.path), "si").map(textOf) : [];

  return all(open("xl/workbook.xml"), "sheet").map((sheet) => {
    const id = [...sheet.attributes].find(({ localName, prefix }) => localName === "id" && prefix)?.value;
    const path = links.find((link) => link.id === id)?.path;
    if (!files.has(path)) return [];
    let number = 0;
    return all(open(path), "row").map((row) => {
      number = Number(row.getAttribute("r")) || number + 1;
      const cells = [];
      for (const cell of all(row, "c")) {
        const column = cell.hasAttribute("r") ? columnNumber(cell.getAttribute("r").replace(/\d+/, "")) : cells.length;
        const type = cell.getAttribute("t") || "n";
        const value = all(cell, "v")[0]?.textContent ?? "";
        if (type === "inlineStr") cells[column] = textOf(cell);
        else if (type === "s") cells[column] = shared[value] ?? "";
        else if (type === "n") cells[column] = value === "" ? "" : Number(value);
        else cells[column] = value;
      }
      return { number, cells };
    });
  });
}

// Checking

const headingWords = (text) => simplifyText(String(text ?? "").split("(")[0]).trim();
const placeWords = (text) => (simplifyText(text).match(/[\p{L}\d]+/gu) || []).join(" ");

function readValue(cell, { heading, number, maxLength, isLink }) {
  if (!number) {
    const value = String(cell).replace(/\r\n?/g, "\n").trim();
    if (value.length > maxLength) throw new Error(`${heading} has ${value.length.toLocaleString("en-US")} characters. It can have up to ${maxLength.toLocaleString("en-US")}.`);
    if (isLink && !(URL.canParse(value) && new URL(value).protocol === "https:")) throw new Error(`${heading} must be a link that starts with https://.`);
    return value;
  }
  const given = typeof cell === "number" ? cell : Number(cell.replace(/^\s*\$/, "").trim() || NaN);
  const value = Number(given.toFixed(number.digits));
  const isExact = Math.abs(value - given) < 1e-6; // a formula's 4.3 can be 4.300000000000001
  if (!isExact || value < 0 || value > number.max || value === number.above) throw new Error(`${heading} must be ${number.hint}. The cell has “${cell}”.`);
  return value;
}

// What the spreadsheet would change. Nothing is saved yet.
//   reviews: [{ row, place, changes, exists }], exists if the place already has a review on the site
//   same: how many rows say what the site already says
//   problems: what is wrong with the rows that are left out, as text
function checkReviews(sheets, places) {
  const isHeading = ({ cells }) => {
    const words = cells.map(headingWords);
    return words.includes("restaurant") && REVIEW_COLUMNS.some(({ heading }) => words.includes(headingWords(heading)));
  };
  // Numbers can put a title above the headings. The example on the template's help sheet is further down.
  const rows = sheets.find((sheet) => sheet.slice(0, 3).some(isHeading));
  if (!rows) throw new Error("The review columns weren’t found. Please use the template, and keep its headings.");
  const top = rows.findIndex(isHeading);
  const headings = Array.from(rows[top].cells, headingWords);
  const columns = REVIEW_COLUMNS.map((column) => ({ ...column, at: headings.indexOf(headingWords(column.heading)) }));
  const isEmpty = (cell) => cell === undefined || (typeof cell === "string" && !cell.trim());

  const byWords = new Map();
  const remember = (words, place) => byWords.set(words, (byWords.get(words) || new Set()).add(place));
  for (const place of places) {
    remember(placeWords(place.name), place);
    remember(placeWords(labelOf(place)), place);
  }
  function findPlace(text) {
    const exact = places.find((place) => labelOf(place) === text);
    const found = exact ? [exact] : [...(byWords.get(placeWords(text)) || [])];
    if (!found.length) throw new Error(`“${text}” isn’t on the site. Choose it from the list, or add it as a new restaurant first.`);
    if (found.length > 1) throw new Error(`There are ${found.length} places called “${text}”. Choose the one with the right address from the list.`);
    return found[0];
  }

  const result = { reviews: [], same: 0, problems: [] };
  for (const { at, heading } of columns) if (at < 0) result.problems.push(`The column “${heading}” is missing, so nothing from it is used.`);
  const used = new Map();
  for (const { number, cells } of rows.slice(top + 1)) {
    const filled = columns.filter(({ at }) => at >= 0 && !isEmpty(cells[at]));
    const name = cells[headings.indexOf("restaurant")];
    if (!filled.length) continue; // an empty row, or a restaurant that is still to be reviewed
    try {
      if (isEmpty(name)) throw new Error("The restaurant is missing.");
      const place = findPlace(String(name).trim());
      if (used.has(place.id)) throw new Error(`${place.name} is already in row ${used.get(place.id)}.`);
      used.set(place.id, number);
      const values = filled.map((column) => [column.field, readValue(cells[column.at], column)]);
      const changes = Object.fromEntries(values.filter(([field, value]) => value !== (place[field] ?? null)));
      if (Object.keys(changes).length) result.reviews.push({ row: number, place, changes, exists: isOnSite(place) });
      else result.same++;
    } catch (err) {
      result.problems.push(`Row ${number}: ${err.message}`);
    }
  }
  return result;
}

// "rating 4.1 → 4.3, new written review"
function describeChanges({ place, changes }) {
  return REVIEW_COLUMNS.filter(({ field }) => field in changes).map(({ field, label, number }) => {
    const before = place[field] ?? null;
    if (!number) return before === null ? label : `new ${label}`;
    const show = (value) => `${field === "orderPrice" ? "$" : ""}${value.toFixed(number.digits)}`;
    return `${label} ${before === null ? "" : `${show(before)} → `}${show(changes[field])}`;
  }).join(", ");
}

if (typeof module !== "undefined") module.exports = { checkReviews, describeChanges, fillTemplate, unzip };
