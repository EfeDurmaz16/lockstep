HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/settings"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/x-www-form-urlencoded")
    .method("PUT", HttpRequest.BodyPublishers.ofString("theme=dark&notify=true"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
