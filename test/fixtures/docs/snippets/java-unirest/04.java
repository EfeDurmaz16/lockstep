HttpResponse<String> response = Unirest.get("https://api.example.com/v1/customers/cus_123")
  .header("X-Request-Id", "req-42")
  .asString();
