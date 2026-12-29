$ curl -sS -X POST "https://login-ana:url-pw-secret-1@api.example.com/v1/owners/$OWNER_ID/pets/AbCd1234EfGh5678IjKl?notify=true&api_key=query-secret-2&page=zebra-secret-3#frag-secret-4" \
  -H 'Authorization: Bearer header-secret-5' \
  -H "X-Api-Key: header-secret-6" \
  -H 'X-Trace: trace-secret-7' \
  -H 'Referer: https://app.example.com/?session=referer-secret-8' \
  -H 'Content-Type: application/json' \
  --user 'ana-the-owner:user-secret-9' \
  --oauth2-bearer bearer-secret-10 \
  -b 'session=cookie-secret-11; theme=dark' \
  --cert ./client.pem:cert-secret-12 \
  --pass key-secret-13 \
  -x http://proxy-user:proxy-secret-14@proxy.example.com:8080 \
  --proxy-header 'Proxy-Authorization: Basic cHJveHk6cHJveHktc2VjcmV0LTE1' \
  --proxy-user proxy:proxy-secret-16 \
  --compressed -o /home/ana/out-secret-17.json \
  --data-raw $'{"name": "body-secret-18", "age": 3, "password": "body-secret-19", "tags": ["tag-secret-20"], "body-secret-19": 1, "header-secret-5": 2, "cert-secret-12": 3, "proxy-secret-16": 4, "note": "it\'s"}' \
  | jq '.id' > pipe-secret-21.json
