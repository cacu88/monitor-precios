# Stage 0: read gtin/price from Disco-group product pages (JSON-LD). Read-only, 2 s apart.
import json, re, sys, time, urllib.request
UA = "monitor-precios-demo/0.1 (portfolio project)"
res = {}
for url in sys.argv[1:]:
    html = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=10).read().decode("utf-8", "replace")
    g = re.search(r'"gtin\d*"\s*:\s*"(\d+)"', html); p = re.search(r'"price"\s*:\s*"?([\d.]+)', html)
    n = re.search(r'"@type"\s*:\s*"Product"[^}]*?"name"\s*:\s*"([^"]+)"', html) or re.search(r'<title>([^<]+)', html)
    gtin13 = g.group(1).lstrip("0").zfill(13) if g else None
    res[url] = {"gtin13": gtin13, "price": p.group(1) if p else None}
    print(f"{gtin13} | ${res[url]['price']} | {url.split('/product/')[1]}")
    time.sleep(2)
import os; json.dump(res, open(os.environ.get("OUT", "basket/disco-check.json"), "w"), indent=1)
