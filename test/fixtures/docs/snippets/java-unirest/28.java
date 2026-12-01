HttpResponse<String> response = Unirest.post("https://api.example.com/v1/contacts")
  .header("Content-Type", "application/json")
  .body("{\"first-name\":\"Ada\",\"has space\":true,\"class\":\"x\",\"default\":1}")
  .asString();
