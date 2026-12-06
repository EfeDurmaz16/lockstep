HttpResponse<String> response = Unirest.post("https://api.example.com/v1/orders")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("{\"customer\":\"cus_123\",\"items\":[{\"sku\":\"A-1\",\"quantity\":2},{\"sku\":\"B-2\",\"quantity\":1}],\"paid\":false,\"note\":null,\"total\":1999}")
  .asString();
