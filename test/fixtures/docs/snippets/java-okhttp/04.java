OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/customers/cus_123")
  .get()
  .addHeader("X-Request-Id", "req-42")
  .build();

Response response = client.newCall(request).execute();
