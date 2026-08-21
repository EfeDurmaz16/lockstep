import { StripeResource } from "../../StripeResource.js";
export declare class CustomerResource extends StripeResource {
  retrieve(id: string): Promise<unknown>;
  create(params?: object): Promise<unknown>;
  list(params?: object): Promise<unknown>;
  update(id: string, params?: object): Promise<unknown>;
  del(id: string): Promise<unknown>;
}
