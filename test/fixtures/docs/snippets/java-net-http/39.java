HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v2/orders/ord_9/items"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"sku\":\"X\",\"quantity\":1,\"options\":{\"gift\":true}}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
