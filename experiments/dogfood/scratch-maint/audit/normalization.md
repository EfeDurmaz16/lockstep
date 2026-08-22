# Normalization rules

HTTP is the oracle. These rules decide what is a lie.

| Id | Applies | We do | We fail when |
| --- | --- | --- | --- |
| json.sort-keys | json | Sort object keys recursively before compare. | A field value differs after sort. |
| json.keep-null | json | Keep null. Do not treat null as missing. | One side is null and the other is a value or absent. |
| json.keep-extra-fields | json | Keep extra fields. Do not drop unknown keys. | A key exists on only one side. |
| json.number-equality | json | Treat 1 and 1.0 as equal. | Numeric values differ. |
| header.lowercase-names | header | Lowercase header names. | A compared header value differs after lowercase. |
| header.drop-noise | header | Ignore date, server, etag, age, via, connection, keep-alive, transfer-encoding, content-length, x-request-id, x-correlation-id, cf-ray, vary. | Never. These are not client lies. |
| header.accept-equivalent | header | Treat Accept: */* and Accept: application/json as the same when both sides accept JSON. | Accept is a different media family (for example text/html vs application/json). |
| header.compare-auth-content-type | header | Compare authorization and content-type when both traces recorded them. | Authorization is missing on one side, or Content-Type changes request meaning. |
| request.body | json | Compare recorded request bodies when both traces have one. Ignore generated ids already listed on the scenario. | The client sent a different JSON body than HTTP. |
| status.compare | status | Compare HTTP status when both surfaces recorded one. | Statuses differ (200 vs 204 is a mismatch). |
| url.path-encoding | url | Compare the raw request path. Decoded-equal but encoded-different is a lie (%2F vs /). | The client encoded a reserved character the HTTP call did not. |
| url.query-keys | url | Compare query keys and values. Order does not matter. Repeated keys versus a comma-joined value is a lie. | A query parameter is missing, extra, has a different value, or uses a different explode encoding. |
| header.response-relevant | header | Compare recorded response content-type, pagination, and rate-limit headers when both traces have response headers. | Content-type families differ, or a pagination or rate-limit header HTTP sent is missing or different on the client. |
| request.body-encoding | json | A JSON Content-Type with a form-urlencoded body is a lie. Object vs a=b is not the same transfer. | One side sent JSON and the other sent form fields under application/json. |
