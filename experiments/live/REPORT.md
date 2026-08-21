# Live HTTP lab

Public APIs only. No stolen credentials.

| API | Generated | HTTP | TS | Python | Conformant | Detail |
| --- | --- | --- | --- | --- | --- | --- |
| httpbin GET /get | yes | ok | ok | ok | no | headers: expected {"Accept":"application/json","Accept-Encoding":"br, gzip, deflate","Accept-Language":"*","Host":"httpbin.org","Sec-Fetch-Mode":"cors","User-Agent":"lockstep/0.1", |
| JSONPlaceholder GET /posts/1 | yes | ok | ok | ok | yes | HTTP/TS/Python agreed |
| PokeAPI pokemon 1 | yes | ok | ok | ok | yes | HTTP/TS/Python agreed |
| Open-Meteo forecast | yes | ok | ok | ok | no | generationtime_ms: expected 0.0021457672119140625, observed 0.0015497207641601562 |
| Petstore 3 GET /pet/1 | yes | fail | fail | fail | yes | http: Unexpected token 'P', "Pet not found" is not valid JSON |
