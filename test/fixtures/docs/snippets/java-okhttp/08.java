OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"text\":\"café 日本 🚀\",\"lang\":\"fr\"}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/notes")
  .post(body)
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
