# Formo API

Base URL: `https://api.formo.test`

## User

`GET /user` returns the account.

| Method | Path | Notes |
| --- | --- | --- |
| GET | /user/forms | list forms |
| GET | /user/history | activity log |
| GET | /user/logout | end the session |

## Forms

### GET /form/:formID

### GET /form/{formID}/questions

```bash
curl -X POST -d "webhookURL=https://hooks.example.net/in" "https://api.formo.test/form/{formID}/webhooks?apiKey={apiKey}"
```

```bash
curl -X DELETE "https://api.formo.test/form/231456789012"
```

## Labels

```bash
curl --location 'https://api.formo.test/user/labels'
curl --location --request POST 'https://api.formo.test/label' \
  --form 'name="Inbox"'
```
