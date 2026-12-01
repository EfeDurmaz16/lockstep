HttpResponse<String> response = Unirest.get("https://api.example.com/v1/search?q=hello+world&filter=a%26b%3Dc")
  .header("Authorization", "Bearer sk_test_123")
  .asString();
