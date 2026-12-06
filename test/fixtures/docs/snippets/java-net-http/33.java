HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/invoices?status=open&limit=5"))
    .header("Accept", "application/json")
    .header("User-Agent", "docs-example/1.0")
    .method("GET", HttpRequest.BodyPublishers.noBody())
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
