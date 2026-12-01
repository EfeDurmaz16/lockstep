OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/me")
  .get()
  .addHeader("Authorization", "Basic dXNlcjpwYXNz")
  .build();

Response response = client.newCall(request).execute();
