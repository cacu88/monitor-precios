# Stage 0: search El Revoltijo's public WooCommerce Store API. Read-only, 2 s apart.
import json, sys, time, urllib.parse, urllib.request
UA = "monitor-precios-demo/0.1 (portfolio project)"
out = {}
for term in sys.argv[1:]:
    url = "https://www.elrevoltijo.com.uy/wp-json/wc/store/v1/products?" + urllib.parse.urlencode({"search": term, "per_page": 6}, quote_via=urllib.parse.quote)
    data = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=10))
    out[term] = data
    print(f"== {term}")
    for p in data:
        pr = p["prices"]
        print(f"   id {p['id']} | {p['name']} | ${int(pr['price']) / 10 ** pr['currency_minor_unit']:g} | stock {p['is_in_stock']}")
    time.sleep(2)
json.dump(out, open("basket/revoltijo-search.json", "w"), ensure_ascii=False)
