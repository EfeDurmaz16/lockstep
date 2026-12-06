OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"lines\":[{\"id\":\"l1\",\"qty\":1,\"tags\":[\"red\",\"xl\"]},{\"id\":\"l2\",\"qty\":3,\"tags\":[]}]}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/carts")
  .post(body)
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
