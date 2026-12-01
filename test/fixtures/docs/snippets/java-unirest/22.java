HttpResponse<String> response = Unirest.get("https://api.example.com/v1/files/a%20b.txt")
  .header("Authorization", "Bearer sk_test_123")
  .asString();
