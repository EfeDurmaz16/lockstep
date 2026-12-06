OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/customers/cus_123")
  .delete()
  .addHeader("Authorization", "Bearer sk_test_123")
  .build();

Response response = client.newCall(request).execute();
