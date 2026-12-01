HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/locale"))
    .header("Content-Type", "application/x-www-form-urlencoded")
    .method("POST", HttpRequest.BodyPublishers.ofString("city=Z%C3%BCrich&greeting=gr%C3%BC%C3%9F+dich"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
