HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/events"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("[{\"type\":\"a\"},{\"type\":\"b\",\"n\":2}]"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
