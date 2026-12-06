HttpResponse<String> response = Unirest.delete("https://api.example.com/v1/batch")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("{\"ids\":[\"a\",\"b\",\"c\"]}")
  .asString();
