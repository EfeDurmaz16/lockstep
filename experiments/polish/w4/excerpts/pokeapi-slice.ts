export class PokeAPIClient {
constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const listFn = PokeAPIClient.prototype.listPokemon.bind(this);
    const getFn = PokeAPIClient.prototype.getPokemon.bind(this);
    const paginatePokemonFn = PokeAPIClient.prototype.paginatePokemon.bind(this);
    const listAllPokemonFn = PokeAPIClient.prototype.listAllPokemon.bind(this);
    this.pokemon = {
    list: (query, opts) => listFn(query, opts),
    get: (id, opts) => getFn(id, opts),
    paginate: (query?: PokemonListParams) => paginatePokemonFn(query),
    listAll: (query?: PokemonListParams) => listAllPokemonFn(query),
    };

pokemon: {
    /**
     * pokemon.list
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * await client.pokemon.list()
     */
    list: (query?: PokemonListParams, opts?: RequestOptions) => Promise<{
  count?: number;
  next?: string | null;
  previous?: string | null;
  results: Array<{
  name: string;
  url: string;
}>;
}>;
    /**
     * pokemon.get
     * @param id Path parameter.
     * @returns The operation response.
     */
    get: (id: string, opts?: RequestOptions) => Promise<{
  id: number;
  name: string;
}>;
    /**
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.pokemon.paginate()) {}
     */
    paginate: (query?: PokemonListParams) => AsyncGenerator<{
  name: string;
  url: string;
}>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly code?: string;
  readonly type?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string, code?: string, type?: string) {
    super(requestId ? `${status} ${requestId}` : String(status));
    Object.assign(this, { name: "ApiError", status, body, headers, requestId, code: code ?? errorCode(body), type });
  }
}

export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
