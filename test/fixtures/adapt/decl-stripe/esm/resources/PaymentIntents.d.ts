import { StripeResource } from "../../StripeResource.js";
export declare class PaymentIntentResource extends StripeResource {
  retrieve(id: string): Promise<unknown>;
  create(params?: object): Promise<unknown>;
  capture(id: string): Promise<unknown>;
}
