HttpResponse<String> response = Unirest.post("https://api.example.com/v1/notes")
  .header("Content-Type", "application/json")
  .body("{\"text\":\"She said \\\"hi\\\"\\nthen left\\ttab\",\"path\":\"C:\\\\Users\\\\ada\"}")
  .asString();
