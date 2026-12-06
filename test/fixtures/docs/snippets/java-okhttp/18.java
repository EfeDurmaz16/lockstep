OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/me")
  .get()
  .addHeader("Authorization", "Bearer sk_test_123")
  .addHeader("Accept", "application/json")
  .addHeader("Accept-Language", "en-US")
  .addHeader("X-Api-Version", "2024-01-01")
  .addHeader("Cache-Control", "no-cache")
  .build();

Response response = client.newCall(request).execute();
