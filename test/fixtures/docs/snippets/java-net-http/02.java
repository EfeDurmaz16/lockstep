HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/customers?limit=10&starting_after=cus_1"))
    .header("Accept", "application/json")
    .header("Authorization", "Bearer sk_test_123")
    .method("GET", HttpRequest.BodyPublishers.noBody())
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
