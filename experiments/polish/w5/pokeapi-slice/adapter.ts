// Lockstep adapter map. Official SDKs are not Lockstep-shaped.
// kwargs: client.customers.get({ id })  lockstep: client.getCustomer(id)
export const style = "lockstep";

export const routes = {
  "listPokemon": {"operationId":"listPokemon","resource":"pokemon","method":"list","altMethods":["listPokemon"],"pathParams":[],"hasBody":false,"hasQuery":true,"hasHeaders":false,"hasCookies":false},
  "getPokemon": {"operationId":"getPokemon","resource":"pokemon","method":"get","altMethods":["getPokemon"],"pathParams":["id"],"hasBody":false,"hasQuery":false,"hasHeaders":false,"hasCookies":false},
};

