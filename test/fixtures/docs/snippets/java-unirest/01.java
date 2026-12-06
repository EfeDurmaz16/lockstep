HttpResponse<String> response = Unirest.get("https://api.example.com/v1/customers")
  .header("Authorization", "Bearer sk_test_123")
  .asString();
