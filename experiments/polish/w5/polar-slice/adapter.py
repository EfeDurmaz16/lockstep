"""Lockstep adapter map. Official SDKs are not Lockstep-shaped."""

STYLE = "lockstep"

ROUTES = {
  "checkouts:list": {
    "operationId": "checkouts:list",
    "resource": "checkouts",
    "method": "list",
    "altMethods": [
      "checkouts_list"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": true,
    "hasHeaders": false,
    "hasCookies": false
  },
  "checkouts:create": {
    "operationId": "checkouts:create",
    "resource": "checkouts",
    "method": "create",
    "altMethods": [
      "checkouts_create"
    ],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "customers:list": {
    "operationId": "customers:list",
    "resource": "customers",
    "method": "list",
    "altMethods": [
      "customers_list"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": true,
    "hasHeaders": false,
    "hasCookies": false
  },
  "customers:create": {
    "operationId": "customers:create",
    "resource": "customers",
    "method": "create",
    "altMethods": [
      "customers_create"
    ],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "customers:get": {
    "operationId": "customers:get",
    "resource": "customers",
    "method": "get",
    "altMethods": [
      "customers_get"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "customers:update": {
    "operationId": "customers:update",
    "resource": "customers",
    "method": "update",
    "altMethods": [
      "customers_update"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "customers:delete": {
    "operationId": "customers:delete",
    "resource": "customers",
    "method": "delete",
    "altMethods": [
      "customers_delete"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "health": {
    "operationId": "health",
    "resource": "health",
    "method": "health",
    "altMethods": [],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "orders:list": {
    "operationId": "orders:list",
    "resource": "orders",
    "method": "list",
    "altMethods": [
      "orders_list"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": true,
    "hasHeaders": false,
    "hasCookies": false
  },
  "orders:get": {
    "operationId": "orders:get",
    "resource": "orders",
    "method": "get",
    "altMethods": [
      "orders_get"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "products:list": {
    "operationId": "products:list",
    "resource": "products",
    "method": "list",
    "altMethods": [
      "products_list"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": true,
    "hasHeaders": false,
    "hasCookies": false
  },
  "products:create": {
    "operationId": "products:create",
    "resource": "products",
    "method": "create",
    "altMethods": [
      "products_create"
    ],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "products:get": {
    "operationId": "products:get",
    "resource": "products",
    "method": "get",
    "altMethods": [
      "products_get"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  }
}
