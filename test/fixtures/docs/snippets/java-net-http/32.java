HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/webhooks"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"url\":\"https://hooks.example.com/x?a=1&b=2\",\"html\":\"</script><b>hi</b>\"}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
