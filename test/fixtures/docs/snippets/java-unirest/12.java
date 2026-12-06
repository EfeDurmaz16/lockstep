HttpResponse<String> response = Unirest.delete("https://api.example.com/v1/customers/cus_123")
  .header("Authorization", "Bearer sk_test_123")
  .asString();
