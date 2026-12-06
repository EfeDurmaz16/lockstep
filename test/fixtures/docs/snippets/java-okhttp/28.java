OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"first-name\":\"Ada\",\"has space\":true,\"class\":\"x\",\"default\":1}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/contacts")
  .post(body)
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
