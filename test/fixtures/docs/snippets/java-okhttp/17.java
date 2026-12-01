OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("text/plain");
RequestBody body = RequestBody.create(mediaType, "hello world");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/messages")
  .post(body)
  .addHeader("Authorization", "Bearer sk_test_123")
  .addHeader("Content-Type", "text/plain")
  .build();

Response response = client.newCall(request).execute();
