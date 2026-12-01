OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/health?verbose=1")
  .head()
  .build();

Response response = client.newCall(request).execute();
