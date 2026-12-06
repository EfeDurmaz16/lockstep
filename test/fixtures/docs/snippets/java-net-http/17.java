HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/messages"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "text/plain")
    .method("POST", HttpRequest.BodyPublishers.ofString("hello world"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
