HttpResponse<String> response = Unirest.post("https://api.example.com/v1/notes")
  .header("Content-Type", "text/plain")
  .body("line one\nline two")
  .asString();
