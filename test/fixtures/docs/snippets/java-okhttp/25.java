OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"title\":\"New\"}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/documents/doc_1")
  .patch(body)
  .addHeader("Authorization", "Bearer sk_test_123")
  .addHeader("If-Match", "\"etag-1\"")
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
