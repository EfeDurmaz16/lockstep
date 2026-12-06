HttpResponse<String> response = Unirest.get("https://api.example.com/v1/invoices?status=open&limit=5")
  .header("Accept", "application/json")
  .header("User-Agent", "docs-example/1.0")
  .asString();
