declare class Widgets {
  get(id: string): Promise<unknown>;
}
export declare class EvilSdk {
  get widgets(): Widgets;
}
