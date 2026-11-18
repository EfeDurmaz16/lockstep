// @ts-nocheck: an entry fixture, lowered as text and never compiled.
// Synthetic. Module globals plus resource objects: configure, then call pets.list().
export const config = { apiKey: "", baseUrl: "https://api.example.test" };

export const pets = {
  list: () => fetch(config.baseUrl + "/pets"),
};
