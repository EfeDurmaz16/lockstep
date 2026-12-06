OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/customers?limit=10&starting_after=cus_1")
  .get()
  .addHeader("Accept", "application/json")
  .addHeader("Authorization", "Bearer sk_test_123")
  .build();

Response response = client.newCall(request).execute();
