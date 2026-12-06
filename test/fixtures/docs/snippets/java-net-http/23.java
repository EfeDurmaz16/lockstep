HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/measurements"))
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"value\":3.14,\"delta\":-2,\"zero\":0,\"big\":15000000000}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
