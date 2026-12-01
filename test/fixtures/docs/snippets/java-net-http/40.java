HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/profiles"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"handle\":\"ada\",\"age\":36,\"admin\":false,\"score\":0.5,\"tags\":[\"math\",\"poetry\"],\"address\":{\"city\":\"London\",\"zip\":\"W1\"},\"bio\":\"\",\"spouse\":null,\"langs\":[{\"code\":\"en\"}],\"rank\":-1}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
