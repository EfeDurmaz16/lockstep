OkHttpClient client = new OkHttpClient();

Request request = new Request.Builder()
  .url("https://api.acme.dev:8443/v2/status")
  .get()
  .addHeader("Accept", "application/json")
  .build();

Response response = client.newCall(request).execute();
