HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/notes"))
    .header("Content-Type", "text/plain")
    .method("POST", HttpRequest.BodyPublishers.ofString("line one\nline two"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
