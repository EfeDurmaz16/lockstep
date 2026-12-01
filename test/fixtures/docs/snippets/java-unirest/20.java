HttpResponse<String> response = Unirest.post("https://api.example.com/v1/pings")
  .header("Content-Type", "application/json")
  .body("{}")
  .asString();
