# Jikan published-client check

External validation. Not a customer.

`jikanpy` 4.3.2 still sends `GET /v3/anime/{id}`. Live HTTP is `GET /v4/anime/{id}`.

```bash
python3 -m pip install 'jikanpy==4.3.2'
pnpm lockstep audit --config examples/jikan/lockstep.yaml --out lockstep-audit/jikan
```

Do not add this to the 70-incident headline.
