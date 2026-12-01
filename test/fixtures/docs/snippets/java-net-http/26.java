HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/deep"))
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"a\":{\"b\":{\"c\":{\"d\":\"deep\"}}},\"list\":[[1,2],[3]]}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
