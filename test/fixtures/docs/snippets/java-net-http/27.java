HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/search?q=Z%C3%BCrich&lang=de"))
    .header("Accept", "application/json")
    .method("GET", HttpRequest.BodyPublishers.noBody())
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
