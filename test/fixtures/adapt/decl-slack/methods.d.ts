type MethodWithRequiredArgument<A, R> = (args: A) => Promise<R>;
export interface Methods {
  readonly chat: {
    postMessage: MethodWithRequiredArgument<object, unknown>;
    delete: MethodWithRequiredArgument<object, unknown>;
  };
  readonly users: {
    info: (args: object) => Promise<unknown>;
    list: (args?: object) => Promise<unknown>;
  };
}
