HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/search?q=hello+world&filter=a%26b%3Dc"))
    .header("Authorization", "Bearer sk_test_123")
    .method("GET", HttpRequest.BodyPublishers.noBody())
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
