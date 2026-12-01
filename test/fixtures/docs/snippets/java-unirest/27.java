HttpResponse<String> response = Unirest.get("https://api.example.com/v1/search?q=Z%C3%BCrich&lang=de")
  .header("Accept", "application/json")
  .asString();
