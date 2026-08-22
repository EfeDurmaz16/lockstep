"""Lockstep adapter map. Official SDKs are not Lockstep-shaped."""

STYLE = "lockstep"

ROUTES = {
  "listCustomers": {
    "operationId": "listCustomers",
    "resource": "customers",
    "method": "list",
    "altMethods": [
      "listCustomers"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "createCustomer": {
    "operationId": "createCustomer",
    "resource": "customers",
    "method": "create",
    "altMethods": [
      "createCustomer"
    ],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "getCustomer": {
    "operationId": "getCustomer",
    "resource": "customers",
    "method": "get",
    "altMethods": [
      "getCustomer"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "updateCustomer": {
    "operationId": "updateCustomer",
    "resource": "customers",
    "method": "update",
    "altMethods": [
      "updateCustomer"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "getHealth": {
    "operationId": "getHealth",
    "resource": "health",
    "method": "getHealth",
    "altMethods": [],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "listOrders": {
    "operationId": "listOrders",
    "resource": "orders",
    "method": "listOrders",
    "altMethods": [],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": true,
    "hasHeaders": false,
    "hasCookies": false
  },
  "createOrder": {
    "operationId": "createOrder",
    "resource": "orders",
    "method": "createOrder",
    "altMethods": [],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "getOrder": {
    "operationId": "getOrder",
    "resource": "orders",
    "method": "get",
    "altMethods": [
      "getOrder"
    ],
    "pathParams": [
      "id"
    ],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "listOrderItems": {
    "operationId": "listOrderItems",
    "resource": "orders",
    "method": "listOrderItems",
    "altMethods": [],
    "pathParams": [
      "id"
    ],
    "hasBody": false,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "addOrderItem": {
    "operationId": "addOrderItem",
    "resource": "orders",
    "method": "addOrderItem",
    "altMethods": [],
    "pathParams": [
      "id"
    ],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "createShipment": {
    "operationId": "createShipment",
    "resource": "shipments",
    "method": "create",
    "altMethods": [
      "createShipment"
    ],
    "pathParams": [],
    "hasBody": true,
    "hasQuery": false,
    "hasHeaders": false,
    "hasCookies": false
  },
  "getShipment": {
    "operationId": "getShipment",
    "resource": "shipments",
    "method": "get",
    "altMethods": [
      "getShipment"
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
