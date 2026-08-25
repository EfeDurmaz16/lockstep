export declare class PaymentsClient {
  charge(): void;
  refund(): void;
}
export declare class RootClient {
  get live(): PaymentsClient;
  get test(): PaymentsClient;
}
