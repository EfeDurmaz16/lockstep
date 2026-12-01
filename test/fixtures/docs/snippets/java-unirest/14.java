HttpResponse<String> response = Unirest.head("https://api.example.com/v1/files/file_1")
  .header("Authorization", "Bearer sk_test_123")
  .asString();
