OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"enabled\":true,\"archived\":false,\"deleted_at\":null}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/flags")
  .post(body)
  .addHeader("Authorization", "Bearer sk_test_123")
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
