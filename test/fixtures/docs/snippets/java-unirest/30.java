HttpResponse<String> response = Unirest.delete("https://api.example.com/v1/sessions?all=true")
  .header("Authorization", "Bearer sk_test_123")
  .asString();
