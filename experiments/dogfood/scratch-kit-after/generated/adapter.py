"""Lockstep adapter map. Official SDKs are not Lockstep-shaped."""

STYLE = "lockstep"

ROUTES = {
  "ProductCatalog.addToCart": {
    "operationId": "ProductCatalog.addToCart",
    "resource": "addtocart",
    "method": "create",
    "altMethods": [
      "ProductCatalog.addToCart",
      "ProductCatalog_addToCart"
    ],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "ProductCatalog.list": {
    "operationId": "ProductCatalog.list",
    "resource": "list",
    "method": "list",
    "altMethods": [
      "ProductCatalog.list",
      "ProductCatalog_list"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "ProductCatalog.read": {
    "operationId": "ProductCatalog.read",
    "resource": "read",
    "method": "list",
    "altMethods": [
      "ProductCatalog.read",
      "ProductCatalog_read"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "ProductCatalog.search": {
    "operationId": "ProductCatalog.search",
    "resource": "search",
    "method": "list",
    "altMethods": [
      "ProductCatalog.search",
      "ProductCatalog_search"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "Checkout.start": {
    "operationId": "Checkout.start",
    "resource": "start",
    "method": "create",
    "altMethods": [
      "Checkout.start",
      "Checkout_start"
    ],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  }
}
