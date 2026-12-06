OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.example.com/v1/invoices?status=open&limit=5")
  .get()
  .addHeader("Accept", "application/json")
  .addHeader("User-Agent", "docs-example/1.0")
  .build();

Response response = client.newCall(request).execute();
