HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.acme.dev:8443/v2/status"))
    .header("Accept", "application/json")
    .method("GET", HttpRequest.BodyPublishers.noBody())
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
