OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("text/plain");
RequestBody body = RequestBody.create(mediaType, "line one\nline two");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/notes")
  .post(body)
  .addHeader("Content-Type", "text/plain")
  .build();

Response response = client.newCall(request).execute();
