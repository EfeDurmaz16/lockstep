OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"value\":3.14,\"delta\":-2,\"zero\":0,\"big\":15000000000}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/measurements")
  .post(body)
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
