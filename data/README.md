# Restaurant list

`restaurants.json` is the guide's starting list, made by `scripts/build-restaurants.py`. Changes made on the
site's editing page are kept in Firestore, not here. `excluded.json` lists places checked by hand and left off, and
`included.json` county permits checked by hand and listed although the script's rules miss them.

`scripts/names.py` gives all names one capitalization style. A name that should differ goes in its `NAMES` list.

- **Overture Maps Foundation**, https://overturemaps.org, places release 2026-12-16.0: names, addresses and map
  positions, under the Community Data License Agreement Permissive 2.0 (`CDLA-Permissive-2.0.txt`). We chose the
  Mexican restaurants, removed likely closed and duplicate ones, and left out entries that came from Foursquare.
- **County of San Diego** [Food Facility Permits](https://data.sandiegocounty.gov/d/r2v4-ba3x), downloaded
  2026-12-30: used to check which restaurants are open and to add missing names and addresses. Their map positions
  come from Overture places at the same address or on the same block. The County states no license for this data.
