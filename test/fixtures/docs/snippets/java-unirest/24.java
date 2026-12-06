HttpResponse<String> response = Unirest.put("https://api.example.com/v1/settings")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/x-www-form-urlencoded")
  .body("theme=dark&notify=true")
  .asString();
