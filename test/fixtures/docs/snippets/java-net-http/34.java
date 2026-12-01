HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("https://api.example.com/v1/carts"))
    .header("Content-Type", "application/json")
    .method("POST", HttpRequest.BodyPublishers.ofString("{\"lines\":[{\"id\":\"l1\",\"qty\":1,\"tags\":[\"red\",\"xl\"]},{\"id\":\"l2\",\"qty\":3,\"tags\":[]}]}"))
    .build();
HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
System.out.println(response.body());
