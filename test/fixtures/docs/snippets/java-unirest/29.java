HttpResponse<String> response = Unirest.post("https://api.example.com/v1/flags")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("{\"enabled\":true,\"archived\":false,\"deleted_at\":null}")
  .asString();
