HttpResponse<String> response = Unirest.post("https://api.example.com/v1/forms")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/x-www-form-urlencoded")
  .body("expr=a%26b%3Dc%2Bd&name=x")
  .asString();
