HttpResponse<String> response = Unirest.post("https://api.example.com/v1/locale")
  .header("Content-Type", "application/x-www-form-urlencoded")
  .body("city=Z%C3%BCrich&greeting=gr%C3%BC%C3%9F+dich")
  .asString();
