HttpResponse<String> response = Unirest.post("https://api.example.com/v1/customers")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("{\"name\":\"Ada Lovelace\",\"email\":\"ada@example.com\"}")
  .asString();
