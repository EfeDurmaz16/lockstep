OkHttpClient client = new OkHttpClient();

MediaType mediaType = MediaType.parse("application/x-www-form-urlencoded");
RequestBody body = RequestBody.create(mediaType, "city=Z%C3%BCrich&greeting=gr%C3%BC%C3%9F+dich");
Request request = new Request.Builder()
  .url("https://api.example.com/v1/locale")
  .post(body)
  .addHeader("Content-Type", "application/x-www-form-urlencoded")
  .build();

Response response = client.newCall(request).execute();
