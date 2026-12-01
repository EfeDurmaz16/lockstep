HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/templates"))
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"body\":\"Hello {{name}}, it's ${amount} #{x}\",\"price\":\"$5\"}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
