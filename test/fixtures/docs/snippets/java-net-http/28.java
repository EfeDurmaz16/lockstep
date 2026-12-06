HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/contacts"))
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"first-name\":\"Ada\",\"has space\":true,\"class\":\"x\",\"default\":1}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
