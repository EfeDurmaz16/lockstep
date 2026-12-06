HttpResponse<String> response = Unirest.head("https://api.example.com/v1/health?verbose=1")
  .asString();
