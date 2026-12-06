OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/json");
RequestBody body = RequestBody.create(mediaType, "{\"sku\":\"X\",\"quantity\":1,\"options\":{\"gift\":true}}");
Request request = new Request.Builder()
  .url("https://api.example.com/v2/orders/ord_9/items")
  .post(body)
  .addHeader("Authorization", "Bearer sk_test_123")
  .addHeader("Content-Type", "application/json")
  .build();

Response response = client.newCall(request).execute();
