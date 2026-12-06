HttpResponse<String> response = Unirest.patch("https://api.example.com/v1/customers/cus_123")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("{\"email\":\"new@example.com\"}")
  .asString();
