export const path = (statics: TemplateStringsArray, ...params: string[]): string =>
  statics.reduce((out, part, index) => out + part + (index < params.length ? encodeURIComponent(params[index]!) : ''), '');
export function resolveResourceRequestOptions(options: any, build: (options: any) => any): any {
  return build(options ?? {});
}
export function withBodyFinalization(options: any): any {
  return options;
}
