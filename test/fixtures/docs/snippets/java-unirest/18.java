HttpResponse<String> response = Unirest.get("https://api.example.com/v1/me")
  .header("Authorization", "Bearer sk_test_123")
  .header("Accept", "application/json")
  .header("Accept-Language", "en-US")
  .header("X-Api-Version", "2024-01-01")
  .header("Cache-Control", "no-cache")
  .asString();
