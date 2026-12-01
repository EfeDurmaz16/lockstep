OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/search?q=hello+world&filter=a%26b%3Dc")
  .get()
  .addHeader("Authorization", "Bearer sk_test_123")
  .build();

Response response = client.newCall(request).execute();
