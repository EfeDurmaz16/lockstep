import { APIResource } from '../resource';
import { path, resolveResourceRequestOptions } from '../internal/path';

export class Models extends APIResource {
  retrieve(model: string, options?: any): Promise<unknown> {
    return this._client.get(
      path`/models/${model}`,
      resolveResourceRequestOptions(options, (options) => ({ ...options, __security: { bearerAuth: true } })),
    );
  }
}
