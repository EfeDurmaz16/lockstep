HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/notes"))
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"text\":\"café 日本 🚀\",\"lang\":\"fr\"}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
