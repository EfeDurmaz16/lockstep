HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/me"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Accept", "application/json")
    .header("Accept-Language", "en-US")
    .header("X-Api-Version", "2024-01-01")
    .header("Cache-Control", "no-cache")
    .method("GET", HttpRequest.BodyPublishers.noBody())
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
