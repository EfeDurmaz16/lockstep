import { APIResource } from '../resource';

// The legacy text completions resource. Same class name as chat/completions.ts.
export class Completions extends APIResource {
  create(body: { prompt: string; model: string }, options?: any): Promise<unknown> {
    return this._client.post('/completions', { body, ...options });
  }
}
