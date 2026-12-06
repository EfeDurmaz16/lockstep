HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/notes"))
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"text\":\"She said \\\"hi\\\"\\nthen left\\ttab\",\"path\":\"C:\\\\Users\\\\ada\"}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
