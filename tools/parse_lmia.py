"""Read TFWP positive LMIA xlsx files (no openpyxl) and keep Alberta rows.
Usage: python -I parse_lmia.py <dir> <out.json>"""
import json, os, re, sys, zipfile
import xml.etree.ElementTree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}

def rows(path):
    z = zipfile.ZipFile(path)
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
            shared.append("".join(t.text or "" for t in si.iter("{%s}t" % NS["m"])))
    sheet = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
    for r in sheet.iter("{%s}row" % NS["m"]):
        out = {}
        for c in r.findall("m:c", NS):
            col = re.sub(r"\d", "", c.get("r"))
            v = c.find("m:v", NS)
            if c.get("t") == "s" and v is not None:
                val = shared[int(v.text)]
            elif c.get("t") == "inlineStr":
                val = "".join(t.text or "" for t in c.iter("{%s}t" % NS["m"]))
            else:
                val = v.text if v is not None else ""
            out[col] = val.strip()
        yield out

src, dst = sys.argv[1], sys.argv[2]
result = []
for f in sorted(os.listdir(src)):
    if not f.endswith(".xlsx"):
        continue
    quarter = re.search(r"(\d{4}q\d)", f).group(1).upper()
    header, n = None, 0
    for r in rows(os.path.join(src, f)):
        vals = list(r.values())
        if header is None:
            if any(v.strip() == "Employer" for v in vals):
                header = {k: v for k, v in r.items()}
                print(f, "header:", header)
            continue
        h = {header.get(k, k): v for k, v in r.items()}
        prov = h.get("Province/Territory", "")
        if prov.strip().lower() == "alberta":
            result.append({"q": quarter, **h}); n += 1
    print(f, "alberta rows:", n)
json.dump(result, open(dst, "w", encoding="utf-8"), ensure_ascii=False)
print("total", len(result))
