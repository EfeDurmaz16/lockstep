HttpResponse<String> response = Unirest.post("https://api.example.com/v1/events")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("[{\"type\":\"a\"},{\"type\":\"b\",\"n\":2}]")
  .asString();
