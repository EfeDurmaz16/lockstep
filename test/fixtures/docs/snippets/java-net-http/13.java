HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/batch"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/json")
    .method("DELETE", HttpRequest.BodyPublishers.ofString("{\"ids\":[\"a\",\"b\",\"c\"]}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
