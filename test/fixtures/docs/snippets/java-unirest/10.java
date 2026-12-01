HttpResponse<String> response = Unirest.put("https://api.example.com/v1/customers/cus_123")
  .header("Authorization", "Bearer sk_test_123")
  .header("Content-Type", "application/json")
  .body("{\"name\":\"Ada\",\"metadata\":{\"tier\":\"gold\",\"score\":9.5}}")
  .asString();
