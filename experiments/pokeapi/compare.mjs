import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import Pokedex from "pokedex-promise-v2";
import { parseOpenApi } from "../../dist/src/parse.js";
import { clientClassName } from "../../dist/src/generate.js";
import { jsonEqual } from "../../dist/src/normalize.js";
import { withFetchTrace } from "../../dist/src/wire.js";

const BASE = "https://pokeapi.co";

async function httpGet(path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { accept: "application/json", "user-agent": "lockstep-generated/0.1" },
  });
  return { status: response.status, body: await response.json() };
}

function summarize(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { keys: [] };
  const record = value;
  return {
    keys: Object.keys(record).slice(0, 8),
    name: typeof record.name === "string" ? record.name : undefined,
    count: typeof record.count === "number" ? record.count : undefined,
    results: Array.isArray(record.results) ? record.results.length : undefined,
  };
}

const ir = parseOpenApi("pokeapi", readFileSync("experiments/corpus/snapshots/pokeapi.openapi.yml", "utf8"));
const mod = await import(pathToFileURL("/tmp/lockstep-pokeapi-gen/.sdk.js").href);
const Generated = mod[clientClassName(ir)];
const generated = new Generated({ baseUrl: BASE });
const official = new Pokedex();

const rows = [];

{
  const http = await httpGet("/api/v2/pokemon/1/");
  const officialValue = await official.getPokemonByName(1);
  const { value: generatedValue, traces } = await withFetchTrace(() => generated.pokemon.pokemon_retrieve(1));
  rows.push({
    id: "pokemon_retrieve",
    http: http.status,
    officialMatch: jsonEqual(http.body, officialValue),
    generatedMatch: jsonEqual(http.body, generatedValue),
    official: summarize(officialValue),
    generated: summarize(generatedValue),
    wireHasUa: traces[0]?.requestHeaders["user-agent"]?.includes("lockstep-generated"),
  });
}

{
  const http = await httpGet("/api/v2/pokemon/?limit=1");
  const officialValue = await official.getPokemonsList({ limit: 1 });
  const { value: generatedValue } = await withFetchTrace(() => generated.pokemon.pokemon_list({ limit: 1 }));
  rows.push({
    id: "pokemon_list",
    http: http.status,
    officialMatch: jsonEqual(http.body, officialValue),
    generatedMatch: jsonEqual(http.body, generatedValue),
    official: summarize(officialValue),
    generated: summarize(generatedValue),
  });
}

{
  const http = await httpGet("/api/v2/type/1/");
  const officialValue = await official.getTypeByName(1);
  const { value: generatedValue } = await withFetchTrace(() => generated.pokemon.type_retrieve(1));
  rows.push({
    id: "type_retrieve",
    http: http.status,
    officialMatch: jsonEqual(http.body, officialValue),
    generatedMatch: jsonEqual(http.body, generatedValue),
    official: summarize(officialValue),
    generated: summarize(generatedValue),
  });
}

const compared = rows;
console.log(
  JSON.stringify(
    {
      package: { name: "pokedex-promise-v2", version: "4.2.3" },
      generatedClass: clientClassName(ir),
      rows,
      officialMatched: compared.filter((row) => row.officialMatch).length,
      generatedMatched: compared.filter((row) => row.generatedMatch).length,
      compared: compared.length,
    },
    null,
    2,
  ),
);
