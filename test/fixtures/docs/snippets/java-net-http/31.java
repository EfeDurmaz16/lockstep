HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/health?verbose=1"))
    .method("HEAD", HttpRequest.BodyPublishers.noBody())
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
