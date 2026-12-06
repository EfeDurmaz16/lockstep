HttpResponse<String> response = Unirest.get("https://api.acme.dev:8443/v2/status")
  .header("Accept", "application/json")
  .asString();
