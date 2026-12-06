HttpResponse<String> response = Unirest.put("https://api.example.com/v1/customers/cus_9")
  .header("Idempotency-Key", "idem-123")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("{\"name\":\"Grace\"}")
  .asString();
