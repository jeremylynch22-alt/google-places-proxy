#!/usr/bin/env python3
"""Builds data/restaurants.json, the guide's starting list of Mexican restaurants.

    pip install pyarrow
    python3 scripts/build-restaurants.py MEXICAN_PERMITS.csv [OVERTURE_RELEASE]

The CSV file is Jerberto's selection from San Diego County's food permits. It holds owner names
and phone numbers, so keep it out of this public repository. Only its record IDs are read. The
current permits, without owners, are downloaded from the County.

A place is listed when it has a current county restaurant permit and is Mexican according to
Overture Maps or the CSV file, or when Overture is nearly certain it is open and the County
has no ended permit for it. Overture entries that came from Foursquare are skipped, because its
license adds terms. data/excluded.json lists places that were checked by hand and left off, and
data/included.json permits that were checked by hand and listed although the rules miss them.
"""
import collections, csv, difflib, json, pathlib, re, statistics, subprocess, sys, unicodedata, urllib.parse, urllib.request
import pyarrow as pa, pyarrow.compute as pc, pyarrow.fs as fs, pyarrow.parquet as pq

ROOT = pathlib.Path(__file__).resolve().parent.parent
RELEASE = sys.argv[2] if len(sys.argv) > 2 else "2026-12-16.0"
WEST, SOUTH, EAST, NORTH = -117.61, 32.53, -116.08, 33.46
PERMITS = "https://data.sandiegocounty.gov/resource/r2v4-ba3x.json"
PERMIT_TYPES = {"Restaurant Food Facility", "Low Risk Food Facility", "Single Operating Site",
                "Minimal Food Preparation", "Satellite Food Service Operation"}
SKIP = re.compile(r"chipotle|el pollo loco|taco bell|^del taco|qdoba|jack in the box|taco del mar"
                  r"|corporate|^(?!.*restaurant).*catering|food ?truck|taco truck|^(?!.*taco).*market\b", re.I)
# Mailbox ZIP codes that some permits give instead of the street's.
MAIL_ZIPS = {"92023": "92024", "92085": "92084"}
# Words that don't tell one restaurant from another.
COMMON = set("the mexican food restaurant grill taco shop tacos cafe and y de la el los las mex fresh "
             "cocina cantina bar inc llc of seafood mariscos".split())
STREET = {"FIRST": "1ST", "SECOND": "2ND", "THIRD": "3RD", "FOURTH": "4TH", "FIFTH": "5TH", "SIXTH": "6TH",
          "SEVENTH": "7TH", "EIGHTH": "8TH", "NINTH": "9TH", "TENTH": "10TH"}
STREET_NOISE = set("N S E W NORTH SOUTH EAST WEST ST STREET AVE AVENUE BLVD BOULEVARD RD ROAD DR DRIVE HWY "
                   "HIGHWAY HY LN LANE PL PLACE PKWY PARKWAY CT COURT WAY".split())


def overture_places():
    s3 = fs.S3FileSystem(region="us-west-2", anonymous=True, proxy_options=__import__("os").environ.get("HTTPS_PROXY"))
    folder = f"overturemaps-us-west-2/release/{RELEASE}/theme=places/type=place"
    columns = ["id", "bbox", "names", "taxonomy", "confidence", "operating_status", "addresses", "sources"]
    tables = []
    for info in s3.get_file_info(fs.FileSelector(folder)):
        file = pq.ParquetFile(s3.open_input_file(info.path), pre_buffer=True)
        meta = file.metadata
        index = {meta.schema.column(i).path: i for i in range(meta.num_columns)}
        stat = lambda g, name: meta.row_group(g).column(index[f"bbox.{name}"]).statistics
        groups = [g for g in range(meta.num_row_groups)
                  if stat(g, "xmax").max >= WEST and stat(g, "xmin").min <= EAST
                  and stat(g, "ymax").max >= SOUTH and stat(g, "ymin").min <= NORTH]
        if not groups:
            continue
        table = file.read_row_groups(groups, columns=columns)
        x, y = pc.struct_field(table["bbox"], "xmin"), pc.struct_field(table["bbox"], "ymin")
        inside = pc.and_(pc.and_(pc.greater_equal(x, WEST), pc.less_equal(x, EAST)),
                         pc.and_(pc.greater_equal(y, SOUTH), pc.less_equal(y, NORTH)))
        tables.append(table.filter(inside))
    places = []
    for row in pa.concat_tables(tables, promote_options="default").to_pylist():
        address = (row["addresses"] or [{}])[0]
        if row["sources"][0]["dataset"] == "Foursquare" or not address.get("freeform"):
            continue
        taxonomy = row["taxonomy"] or {}
        kinds = [taxonomy.get("primary") or "", *(taxonomy.get("alternates") or [])]
        places.append({
            "id": row["id"], "name": (row["names"] or {}).get("primary") or "",
            "address": address["freeform"], "city": address.get("locality") or "", "zip": (address.get("postcode") or "")[:5],
            "lat": round(row["bbox"]["ymin"], 5), "lng": round(row["bbox"]["xmin"], 5),
            "mexican": any(re.search("mexican_restaurant|taco|burrito", kind) for kind in kinds),
            "confidence": row["confidence"] or 0, "status": row["operating_status"],
        })
    # A few are placed far from their ZIP code, so their position is wrong.
    by_zip = collections.defaultdict(list)
    for place in places:
        by_zip[place["zip"]].append(place)
    middle = {code: [statistics.median(p[axis] for p in group) for axis in ("lat", "lng")] for code, group in by_zip.items()}
    return [p for p in places if abs(p["lat"] - middle[p["zip"]][0]) < 0.3 and abs(p["lng"] - middle[p["zip"]][1]) < 0.3]


def county_permits(included):
    query = {"$select": "record_id as id,record_name as name,permit_status as status,active_permit as active,"
                        "business_type as type,address,city,zip", "$order": "record_id", "$limit": 200000}
    with urllib.request.urlopen(f"{PERMITS}?{urllib.parse.urlencode(query)}", timeout=60) as response:
        rows = json.load(response)
    return [{**row, "zip": MAIL_ZIPS.get(row["zip"][:5], row["zip"][:5]), "city": row.get("city", "")} for row in rows
            if (row.get("type") in PERMIT_TYPES or row["id"] in included)
            and row.get("name") and row.get("address") and row.get("zip")]


def record_ids(path):
    with open(path, encoding="utf-8-sig", newline="") as file:
        return {cell for row in csv.reader(file) for cell in row if re.fullmatch(r"DEH\d{4}-\w+-\d+", cell)}


def words(name):
    plain = unicodedata.normalize("NFKD", name.lower()).encode("ascii", "ignore").decode()
    return re.findall("[a-z0-9]+", re.sub("['’]", "", plain))


def similarity(a, b):
    a, b = set(words(a)), set(words(b))
    if a - COMMON and b - COMMON:
        a, b = a - COMMON, b - COMMON
    return len(a & b) / max(1, min(len(a), len(b)))


def nearly_same(a, b):
    """Al Pancho's and Alpanchos, or D' Soto's Mexican Restaurant and D'Sotos Mexican Food."""
    a, b = ("".join(w for w in words(name) if w not in COMMON) or "".join(words(name)) for name in (a, b))
    return difflib.SequenceMatcher(None, a, b).ratio() >= 0.8


def street_key(place):
    """House number and street name, without unit, direction or street type."""
    text = re.sub(r"\b(STE|SUITE|UNIT)\b.*$|#.*$", "", re.sub(r"[.,']", "", place["address"].upper()))
    parts = [STREET.get(word, word.lstrip("0")) for word in text.split() if word not in STREET_NOISE]
    if len(parts) < 2:
        parts = text.split()  # such as 825 E ST
    return " ".join(parts[:2]), place["zip"]


def tidy(text):
    """Permits are in capitals, with street names such as 05TH AVE and HY 76."""
    text = re.sub(r"\bHY\b", "HWY", re.sub(r"\b0+(?=\d+(ST|ND|RD|TH)\b)", "", text))
    text = re.sub(r"\s+(LLC|INC|CORP|CORPORATION)\.?$", "", re.sub(r"\s+", " ", text.strip()))
    text = " ".join(word if re.search(r"\d", word) and not re.search(r"\d(ST|ND|RD|TH)$", word) else word.capitalize()
                    for word in text.split(" "))
    return re.sub(r"\b(Y|De|Del|And|Of|N)\b(?!$)", lambda m: m[0].lower() if m.start() and m[0] != "N" else m[0], text)


def nearby(permit, streets):
    """The closest known place on the same street within about a block, for an approximate map position."""
    number, _, street = street_key(permit)[0].partition(" ")
    if not number.isdigit():
        return {}
    near = [(abs(int(number) - other), place) for other, place in streets.get((street, permit["zip"]), [])]
    distance, place = min(near, key=lambda item: item[0], default=(None, {}))
    return place if distance is not None and distance <= 100 else {}


def main():
    regions = json.loads(subprocess.check_output(
        ["node", "-p", f"JSON.stringify(require({json.dumps(str(ROOT / 'regionToZips.js'))}))"]))
    region_of = {zip_code: region for region, codes in regions.items() for zip_code in codes}
    overture = overture_places()
    excluded = {place["id"] for place in json.loads((ROOT / "data" / "excluded.json").read_text())}
    included = {place["id"]: place["name"] for place in json.loads((ROOT / "data" / "included.json").read_text())}
    picked = record_ids(sys.argv[1]) | set(included)
    permits = [permit for permit in county_permits(included) if permit["zip"] in region_of]
    # An active permit can have the status Expired: its yearly renewal is late, and the restaurant is still open.
    allowed = {permit["id"]: permit for permit in permits if permit.get("active")}
    ended = collections.defaultdict(list)
    for permit in permits:
        if permit["id"] not in allowed:
            ended[street_key(permit)].append(permit["name"])

    at_address, in_zip = collections.defaultdict(list), collections.defaultdict(list)
    for permit in allowed.values():
        at_address[street_key(permit)].append(permit)
        in_zip[permit["zip"]].append(permit)

    result, used, taken = [], set(), collections.defaultdict(list)

    def add(id_, name, address, city, zip_code, lat, lng):
        # Without the ZIP code, because the two sources sometimes disagree on it.
        names = taken[street_key({"address": address, "zip": zip_code})[0]]
        if id_ in excluded or (id_ not in included and SKIP.search(name)) or any(nearly_same(name, other) for other in names):
            return
        names.append(name)
        result.append({"id": id_, "name": name, "address": f"{address}, {city}, CA {zip_code}",
                       "region": region_of[zip_code], "lat": lat, "lng": lng})

    mexican = [p for p in overture if p["mexican"] and p["zip"] in region_of
               and p["status"] != "permanently_closed" and p["confidence"] >= 0.3]
    def at_same_address(place):
        return [p for p in at_address.get(street_key(place), []) if similarity(place["name"], p["name"]) >= 0.5]

    points = {street_key(p): p for p in overture}
    streets = collections.defaultdict(list)
    for (key, zip_code), place in points.items():
        number, _, street = key.partition(" ")
        if number.isdigit():
            streets[(street, zip_code)].append((int(number), place))

    # Places at a permit's address go first, so that one with an old address can't take the permit.
    for place in sorted(mexican, key=lambda p: (not at_same_address(p), -p["confidence"])):
        matches, moved = at_same_address(place), False
        if not matches:
            own = set(words(place["name"])) - COMMON
            matches = [p for p in in_zip[place["zip"]] if own and set(words(p["name"])) - COMMON == own]
            moved = len(matches) == 1
            if not moved:
                matches = []
        name, address, city, position = place["name"].strip(), place["address"].strip(), place["city"].strip(), place
        if matches:
            permit = max(matches, key=lambda p: similarity(place["name"], p["name"]))
            if permit["id"] in used:
                continue
            used.add(permit["id"])
            if SKIP.search(name):
                name = tidy(permit["name"])
            if moved:  # the County's address is the current one
                address, city = tidy(permit["address"]), tidy(permit["city"])
                position = points.get(street_key(permit)) or nearby(permit, streets) or place
        elif (place["confidence"] < 0.97 or place["status"] != "open"
              or any(similarity(place["name"], name) >= 0.5 for name in ended.get(street_key(place), []))):
            continue
        add(place["id"], name, address, city, place["zip"], position["lat"], position["lng"])

    for permit in allowed.values():
        if permit["id"] in picked - used:
            point = points.get(street_key(permit)) or nearby(permit, streets)
            add(permit["id"], included.get(permit["id"]) or tidy(permit["name"]), tidy(permit["address"]), tidy(permit["city"]), permit["zip"],
                point.get("lat"), point.get("lng"))

    result.sort(key=lambda p: (p["name"].lower(), p["address"]))
    lines = ",\n".join(json.dumps(p, ensure_ascii=False, separators=(",", ":")) for p in result)
    (ROOT / "data" / "restaurants.json").write_text(f"[\n{lines}\n]\n", encoding="utf-8")
    print(len(result), "places,", sum(p["lat"] is None for p in result), "without a map position")
    print(collections.Counter(p["region"] for p in result), sum(p["id"].startswith("DEH") for p in result), "from permits only")


main()
