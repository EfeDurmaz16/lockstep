HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/flags"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"enabled\":true,\"archived\":false,\"deleted_at\":null}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
