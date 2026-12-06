# Quickstart

## Send an email

```bash
curl -X POST https://api.acme.test/emails \
  -H "Authorization: Bearer re_123" \
  -d '{"form": "a@acme.test", "to": "b@acme.test"}'
```

## List emails

```bash
curl -X GET https://api.acme.test/email
```

## List emails again

```bash
curl -X GET https://api.acme.test/email
```
