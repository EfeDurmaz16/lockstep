HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/tokens"))
    .header("Content-Type", "application/x-www-form-urlencoded")
    .method("POST", HttpRequest.BodyPublishers.ofString("grant_type=client_credentials&scope=read+write"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
