HttpResponse<String> response = Unirest.post("https://api.example.com/v1/carts")
  .header("Content-Type", "application/json")
  .body("{\"lines\":[{\"id\":\"l1\",\"qty\":1,\"tags\":[\"red\",\"xl\"]},{\"id\":\"l2\",\"qty\":3,\"tags\":[]}]}")
  .asString();
