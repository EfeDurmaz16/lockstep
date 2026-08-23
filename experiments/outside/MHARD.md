# MHARD (O3)

Declared in `MHARD-DECLARE.md` before generate. Spec: local httpbin snapshot. Spec is not in git. Generate ran offline to `/tmp/lockstep-httpbin`.

Httpbin has 73 operations and **zero** `operationId`s. The human name in the declared method is therefore the parser fallback id (`anything_list_2`, …). That is not a name an author wrote.

## Score

| Metric | Value | Method |
| --- | --- | --- |
| MHARD | **0/73** | `namesAgree(resource.method, operationId)` |
| MHARD-role | 4/73 | `oursKind === impliedRoleFromMethod(operationId)` |
| MN held-out (unchanged) | 125/2451 | not rewritten |

0/73 is what the declared method produces when every operationId is invented and then compared to `resource.method`. It is not a claim that every generated name is empty. The names exist. They do not match the fallback ids.

## Generated names (hand read)

Nested TypeScript from the offline kit. An owner of httpbin.org would not ship the names below.

### Numbered collision leftovers

PUT and PATCH both want `.update`. The second keeps the invented id.

| Name | Path | Why unshippable |
| --- | --- | --- |
| `anything.anything_update_4` | PUT /anything | numbered leftover |
| `anything.anything_update_5` | PATCH /anything | numbered leftover |
| `anything.anything_delete_6` | DELETE /anything | numbered leftover; pair of `/anything` and `/anything/{anything}` |
| `anything.anything_update_9` | PUT /anything/{anything} | numbered leftover |
| `anything.anything_update_10` | PATCH /anything/{anything} | numbered leftover |
| `anything.anything_delete_11` | DELETE /anything/{anything} | numbered leftover |
| `digestAuth.auth_get_31` | GET /digest-auth/{qop}/{user}/{passwd} | three digest variants, all want `.get` |
| `digestAuth.auth_get_32` | GET /digest-auth/…/{algorithm} | same |
| `digestAuth.auth_get_33` | GET /digest-auth/…/{stale_after} | same |
| `delay.dynamic_data_update_26` | PUT /delay/{delay} | numbered leftover |
| `delay.dynamic_data_update_27` | PATCH /delay/{delay} | numbered leftover |
| `redirectTo.redirects_update_56` | PUT /redirect-to | numbered leftover |
| `redirectTo.redirects_update_57` | PATCH /redirect-to | numbered leftover |
| `status.status_codes_update_66` | PUT /status/{codes} | numbered leftover |
| `status.status_codes_update_67` | PATCH /status/{codes} | numbered leftover |

### Method named after the resource

| Name | Path | Why unshippable |
| --- | --- | --- |
| `anything.anything` | POST /anything/{anything} | `client.anything.anything(id)` |
| `delay.delay` | POST /delay/{delay} | same class |
| `status.status` | POST /status/{codes} | same class |

### `list` and pager on a singleton GET

These are not collections. The classifier still marks them `list` and emits `paginate` / `listAll`.

`bearer.list`, `get.list`, `uuid.list`, `drip.list`, `image.list`, `imageJpeg.list`, `imagePng.list`, `imageSvg.list`, `imageWebp.list`, `headers.list`, `ip.list`, `userAgent.list`, `brotli.list`, `deflate.list`, `deny.list`, `encodingUtf8.list`, `gzip.list`, `html.list`, `root.list`, `xml.list`, `cache.list`, `cookiesSet.list` (this **sets** cookies), `redirectTo.list`.

Each of those also ships `paginate` and deprecated `listAll`.

### Reserved-word escape

| Name | Path | Why unshippable |
| --- | --- | --- |
| `delete_.delete` | DELETE /delete | underscore escape of a keyword |

### Names an owner might ship

`anything.list` / `create` / `get` are readable if you accept `/anything` as a resource. `cookies.list`, `cookies.delete`, `basicAuth.get`, `hiddenBasicAuth.get`, `post.create`, `put.update`, `patch.update`, `robots.txt` (`client.robots.txt()`), `base64.get`, `bytes.get`, `stream.get` are the least embarrassing.

They are a minority.

## What this says

The hard spec did what the criterion asked: no reusable schemas, no authored ids. The naming pass invents a resource and a verb, then the generate pass collides and falls back to the invented id. MHARD 0/73 is the mechanical score. The numbered leftovers and singleton pagers are the names a stranger would see.
