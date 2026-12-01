OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"handle\":\"ada\",\"age\":36,\"admin\":false,\"score\":0.5,\"tags\":[\"math\",\"poetry\"],\"address\":{\"city\":\"London\",\"zip\":\"W1\"},\"bio\":\"\",\"spouse\":null,\"langs\":[{\"code\":\"en\"}],\"rank\":-1}");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/profiles")
  .post(body)
  .addHeader("Authorization", "Bearer sk_test_123")
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
