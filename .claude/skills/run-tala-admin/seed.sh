#!/usr/bin/env bash
# Seed a demo business through the API with the service token: two stores, a small menu,
# two open tabs and a customer. Prints the tenant id. Usage: seed.sh <api-port> <service-token>
set -euo pipefail
PORT=${1:?api port}
TOKEN=${2:?service token}
B="http://127.0.0.1:$PORT/tala/v1"
H=(-H "authorization: Bearer $TOKEN" -H 'content-type: application/json')
id() { python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])'; }

# The service identity's subject is "service": as owner, the admin in token mode can open it.
TID=$(curl -sf -X POST "$B/tenants" "${H[@]}" \
  -d "{\"name\":\"Demo Café\",\"slug\":\"demo-$RANDOM\",\"defaultCurrency\":\"USD\",\"ownerSubject\":\"service\"}" | id)
P="$B/tenants/$TID"
post() { curl -sf -X POST "$P$1" "${H[@]}" -d "$2"; }

SID=$(post /stores '{"name":"Main Street","slug":"main","currency":"USD"}' | id)
post /stores '{"name":"Harbor Lounge","slug":"harbor","currency":"USD"}' >/dev/null
TAX=$(post /tax-rates '{"name":"Sales tax","rateBps":825}' | id)
COFFEE=$(post /categories '{"name":"Coffee"}' | id)
PASTRY=$(post /categories '{"name":"Pastries"}' | id)
CROISSANT=""
for spec in "Espresso:300:$COFFEE" "Latte:450:$COFFEE" "Cappuccino:425:$COFFEE" \
  "Cold brew:500:$COFFEE" "Croissant:350:$PASTRY" "Pain au chocolat:400:$PASTRY" \
  "Banana bread:375:$PASTRY"; do
  IFS=: read -r name price cat <<<"$spec"
  item=$(post /items "{\"name\":\"$name\",\"taxRateId\":\"$TAX\",\"categoryIds\":[\"$cat\"],\"variants\":[{\"name\":\"Regular\",\"priceMinor\":$price}]}")
  if [ "$name" = Croissant ]; then
    CROISSANT=$(python3 -c 'import sys,json;print(json.load(sys.stdin)["variants"][0]["id"])' <<<"$item")
  fi
done
post /orders "{\"storeId\":\"$SID\",\"isTab\":true,\"tabName\":\"Table 4\",\"lines\":[{\"variantId\":\"$CROISSANT\",\"quantity\":2}]}" >/dev/null
post /orders "{\"storeId\":\"$SID\",\"isTab\":true,\"tabName\":\"Ana at the bar\",\"lines\":[{\"variantId\":\"$CROISSANT\"}]}" >/dev/null
post /customers '{"name":"Marta López","email":"marta@example.com"}' >/dev/null
echo "$TID"
