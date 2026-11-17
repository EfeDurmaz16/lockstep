import { APIResource } from '../../resource';
import { resolveResourceRequestOptions, withBodyFinalization } from '../../internal/path';

export class Completions extends APIResource {
  create(body: { messages: unknown[]; model: string; stream?: boolean }, options?: any): Promise<unknown> {
    return this._client.post(
      '/chat/completions',
      resolveResourceRequestOptions(options, (options) => withBodyFinalization({ body, ...options, stream: body.stream ?? false })),
    );
  }
}
