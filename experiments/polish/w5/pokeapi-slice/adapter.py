"""Lockstep adapter map. Official SDKs are not Lockstep-shaped."""

STYLE = "lockstep"

ROUTES = {
  "listPokemon": {
    "operationId": "listPokemon",
    "resource": "pokemon",
    "method": "list",
    "altMethods": [
      "listPokemon"
    ],
    "pathParams": [],
    "hasBody": false,
    "hasQuery": true,
    "hasHeaders": false,
    "hasCookies": false
  },
  "getPokemon": {
    "operationId": "getPokemon",
    "resource": "pokemon",
    "method": "get",
    "altMethods": [
      "getPokemon"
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
