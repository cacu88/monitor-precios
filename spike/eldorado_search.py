# Stage 0: search El Dorado's public VTEX catalog for basket candidates. Read-only, 2 s apart.
import json, sys, time, urllib.parse, urllib.request
UA = "monitor-precios-demo/0.1 (portfolio project)"
out = {}
for term in sys.argv[1:]:
    url = "https://www.eldorado.com.uy/api/catalog_system/pub/products/search?" + urllib.parse.urlencode({"ft": term, "_from": 0, "_to": 4}, quote_via=urllib.parse.quote)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        data = json.load(urllib.request.urlopen(req, timeout=10))
    except Exception as e:
        print(term, "ERROR", e); continue
    out[term] = data
    print(f"== {term}")
    for p in data[:5]:
        it = p["items"][0]; o = it["sellers"][0]["commertialOffer"]
        print(f"   {p['productName']} | ean {it.get('ean')} | ${o['Price']} | qty {o['AvailableQuantity']}")
    time.sleep(2)
json.dump(out, open("basket/eldorado-search.json", "w"), ensure_ascii=False)
