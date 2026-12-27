"""Build the offline allowlist from local, reviewed public data. See assets/cities.md."""
import argparse
import html
import json
import math
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path

# FIPS admin1 codes in the order of the mainland province codes in pca.json.
PROVINCES = "22 28 10 24 20 19 05 08 23 04 02 01 07 03 25 09 12 11 30 16 31 33 32 18 29 14 26 15 06 21 13".split()
# Only manually reviewed aliases. GeoNames alternatenames also contains old names,
# names of neighbourhoods and airport codes. They are not safe general aliases.
ALIASES = {
    "1850147": ["东京", "東京"], "1857910": ["京都"], "1853909": ["大阪"],
    "2128295": ["札幌"], "1848354": ["横滨"], "1835848": ["首尔", "首爾"],
    "1819729": ["香港"], "1821274": ["澳门", "澳門", "Macao"], "1668341": ["台北", "臺北"],
    "1880252": ["新加坡"], "1609350": ["曼谷"], "1735161": ["吉隆坡"],
    "292223": ["迪拜"], "2643743": ["伦敦"], "2988507": ["巴黎"],
    "2950159": ["柏林"], "3169070": ["罗马"], "3117735": ["马德里"],
    "3128760": ["巴塞罗那"], "2759794": ["阿姆斯特丹"], "2761369": ["维也纳"],
    "5128581": ["纽约", "New York", "NYC"], "5368361": ["洛杉矶"], "5391959": ["旧金山"],
    "4887398": ["芝加哥"], "5809844": ["西雅图"], "4140963": ["华盛顿", "Washington DC"],
    "6167865": ["多伦多"], "6173331": ["温哥华"], "2147714": ["悉尼"],
    "2158177": ["墨尔本"], "2193733": ["奥克兰"], "524901": ["莫斯科"],
    "360630": ["开罗"], "3451190": ["里约热内卢"], "3435910": ["布宜诺斯艾利斯"],
}


def key(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.lower()) if c.isalnum())


def places(folder, name):
    with zipfile.ZipFile(folder / (name + ".zip")) as archive:
        for line in archive.open(name + ".txt"):
            row = line.decode().rstrip("\n").split("\t")
            if name == "CN" and row[7] in ("ADM2", "ADM3"):
                yield row
            elif row[7] in ("PPL", "PPLA", "PPLA2", "PPLA3", "PPLA4", "PPLC", "PPLG") and row[8] and row[17]:
                yield row


def workbook(folder, file):
    # Public WUP F20/F21 data worksheets, no formula or macro execution.
    with zipfile.ZipFile(folder / file) as archive:
        strings = ["".join(c.itertext()) for c in ET.fromstring(archive.read("xl/sharedStrings.xml"))]
        with archive.open("xl/worksheets/sheet2.xml") as sheet:
            for _, element in ET.iterparse(sheet):
                if not element.tag.endswith("}row"):
                    continue
                row = {}
                for cell in element:
                    value = cell.findtext("{*}v")
                    if value is not None:
                        col = re.sub("[0-9]", "", cell.get("r"))
                        row[col] = strings[int(value)] if cell.get("t") == "s" else value
                yield row
                element.clear()


def nearby(place, lat, lng):
    dy = float(place[4]) - float(lat)
    dx = (float(place[5]) - float(lng)) * math.cos(math.radians(float(lat)))
    return 111 * math.hypot(dx, dy) < 22


def mainland(folder, groups):
    provinces = json.loads((folder / "pca.json").read_text("utf8"))
    names = dict(zip(PROVINCES, provinces, strict=True))
    coordinates = defaultdict(list)
    for place in places(folder, "CN"):
        if place[7] in ("ADM2", "ADM3", "PPLC", "PPLA", "PPLA2", "PPLA3"):
            for alias in place[3].split(","):
                if alias.endswith("市"):
                    coordinates[names.get(place[10]), alias, place[6]].append(place)
    codes = {}
    for file in ["areas.json", "prefectures.json"]:
        for row in json.loads((folder / file).read_text("utf8")):
            if row["name"].endswith("市"):
                codes[row["name"]] = row["code"].ljust(6, "0")
    codes.update({"北京市": "110000", "天津市": "120000", "上海市": "310000", "重庆市": "500000"})
    for province, districts in provinces.items():
        cities = [province] if province.endswith("市") else [
            city for district, towns in districts.items() for city in [district, *towns] if city.endswith("市")
        ]
        for city in sorted(set(cities)):
            name = city[:-1] if len(city) > 2 else city
            entry = [name, "CN-" + codes[city], None, None, []]
            candidates = coordinates[province, city, "A"] or coordinates[province, city, "P"]
            if len(candidates) == 1:
                place = candidates[0]
                alias = re.sub(r" (Shi|Municipality|City|Cty|Prefecture|Region)$", "", place[2])
                seats = [p for p in coordinates[province, city, "P"] if key(p[2]) == key(alias)]
                if len(seats) == 1:
                    place = seats[0]
                if " " not in alias:
                    entry[2:] = [round(float(place[4]), 4), round(float(place[5]), 4), [alias]]
            groups["CN", province, "Asia/Shanghai", province].append(entry)
    assert sum(map(len, groups.values())) == 694


def overseas(folder, groups):
    areas = {}
    for line in (folder / "admin1.txt").read_text("utf8").splitlines():
        code, name, *_ = line.split("\t")
        areas[code] = name
    cities = list(places(folder, "cities15000"))
    index = defaultdict(list)
    for place in cities:
        for name in {key(place[1]), key(place[2])}:
            index[place[8], name].append(place)
    matches = set()

    def match(country, label, lat, lng):
        candidates = {p[0] for n in re.split(r"[()]", label) if n for p in index[country, key(n)]
                      if nearby(p, lat, lng)}
        if len(candidates) == 1:
            matches.update(candidates)

    rows = workbook(folder, "UN-cities.xlsx")
    assert next(rows)["BJ"] == "2025"
    for row in rows:
        if row.get("BJ") and float(row["BJ"]) >= 50 and row["F"] != "CN":
            match(row["F"], row["H"], row["K"], row["J"])
    for row in workbook(folder, "UN-capitals.xlsx"):
        if row.get("I") == "City":
            match(row["F"], row["H"], row["K"], row["L"])

    uk = set()
    page = (folder / "uk.html").read_text("utf8")
    for section, area in [("england", "ENG"), ("scotland", "SCT"), ("wales", "WLS"), ("northern-ireland", "NIR")]:
        block = page.split('<h4 id="' + section + '">')[1].split("</ul>")[0]
        for label in re.findall(r"<li>([^<]+)</li>", block):
            uk.add((area, key(html.unescape(label))))
    with zipfile.ZipFile(folder / "us.zip") as archive:
        for line in archive.open(archive.namelist()[0]):
            row = line.decode("utf8").strip().split("|")
            if row[5] != "25" or row[6] != "A" or not row[4].endswith(" city"):
                continue
            label = row[4][:-5]
            for place in index["US", key("New York City" if label == "New York" else label)]:
                if place[10] == row[0] and nearby(place, row[11], row[12]):
                    matches.add("US" + place[0])

    # Independently checked metropolitan centres and exceptions (see cities.md).
    reviewed = {"1857910", "1848354", "1821274", "2172517", "4140963", "5391959"}
    for place in cities:
        code, name, ascii_name = place[:3]
        country, area, zone = place[8], place[10] or "-", place[17]
        if country == "CN":
            continue
        if country == "US":
            use = "US" + code in matches
        elif country == "GB":
            use = (area, key(name)) in uk and place[7] != "PPL"
        else:
            use = code in matches
        if not use and code not in reviewed:
            continue
        if "/" in name or "/" in ascii_name:
            continue
        aliases = ([ascii_name] if ascii_name != name else []) + ALIASES.get(code, [])
        group = country, area, zone, areas.get(country + "." + area, "")
        groups[group].append([name, "GN-" + code, round(float(place[4]), 4), round(float(place[5]), 4), aliases])


def build(folder, output):
    groups = defaultdict(list)
    mainland(folder, groups)
    overseas(folder, groups)
    rows = []
    for region, cities in sorted(groups.items()):
        counts = defaultdict(int)
        spellings = defaultdict(int)
        for city in cities:
            counts[city[0].casefold()] += 1
            for spelling in {city[0], *city[4]}:
                spellings[spelling.casefold()] += 1
        safe = [c for c in sorted(cities) if counts[c[0].casefold()] == 1]
        # A transliteration must never shadow another city's canonical spelling
        # within the same subdivision (e.g. Kalol and Kālol).
        for city in safe:
            city[4] = [alias for alias in city[4] if spellings[alias.casefold()] == 1]
        if safe:
            rows.append(json.dumps([*region, safe], ensure_ascii=False, separators=(",", ":")))
    output.write_text("[\n" + ",\n".join(rows) + "\n]\n", encoding="utf8", newline="\n")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("folder", type=Path)
    args.add_argument("output", type=Path)
    options = args.parse_args()
    build(options.folder, options.output)
