HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/customers/cus_123"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/json")
    .method("PATCH", HttpRequest.BodyPublishers.ofString("{\"email\":\"new@example.com\"}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
