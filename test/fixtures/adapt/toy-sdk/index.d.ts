declare class Widgets {
  get(id: string): Promise<unknown>;
  list(): Promise<unknown>;
}
export declare class ToySdk {
  get widgets(): Widgets;
}
