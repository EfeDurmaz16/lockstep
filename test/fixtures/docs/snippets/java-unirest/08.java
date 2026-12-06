HttpResponse<String> response = Unirest.post("https://api.example.com/v1/notes")
  .header("Content-Type", "application/json")
  .body("{\"text\":\"café 日本 🚀\",\"lang\":\"fr\"}")
  .asString();
