HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/forms"))
    .header("Authorization", "Bearer sk_test_123")
    .header("Content-Type", "application/x-www-form-urlencoded")
    .method("POST", HttpRequest.BodyPublishers.ofString("expr=a%26b%3Dc%2Bd&name=x"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
