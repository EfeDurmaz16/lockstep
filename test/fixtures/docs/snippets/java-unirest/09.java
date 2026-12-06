HttpResponse<String> response = Unirest.post("https://api.example.com/v1/templates")
  .header("Content-Type", "application/json")
  .body("{\"body\":\"Hello {{name}}, it's ${amount} #{x}\",\"price\":\"$5\"}")
  .asString();
