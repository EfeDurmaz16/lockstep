HttpResponse<String> response = Unirest.patch("https://api.example.com/v1/documents/doc_1")
  .header("Authorization", "Bearer sk_test_123")
  .header("If-Match", "\"etag-1\"")
  .header("Content-Type", "application/json")
  .body("{\"title\":\"New\"}")
  .asString();
