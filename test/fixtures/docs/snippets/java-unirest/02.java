HttpResponse<String> response = Unirest.get("https://api.example.com/v1/customers?limit=10&starting_after=cus_1")
  .header("Accept", "application/json")
  .header("Authorization", "Bearer sk_test_123")
  .asString();
