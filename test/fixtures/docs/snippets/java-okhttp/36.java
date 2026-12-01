OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"name\":\"Grace\"}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/customers/cus_9")
  .put(body)
  .addHeader("Idempotency-Key", "idem-123")
  .addHeader("Authorization", "Bearer sk_test_123")
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
