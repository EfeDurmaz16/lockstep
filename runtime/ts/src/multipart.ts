// Request bodies that are not JSON: application/x-www-form-urlencoded pairs and multipart FormData.
// formBodyPairs is the text the generator kept as FORM_MARSHAL_TS (src/formbody.ts); the harness keeps its own copy.

export function formBodyPairs(body: unknown): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(prefix, item);
      return;
    }
    if (typeof value === "object") {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        walk(prefix ? `${prefix}[${key}]` : key, inner);
      }
      return;
    }
    out.push([prefix, String(value)]);
  };
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) walk(key, value);
  }
  return out;
}

export const UPLOAD_BRAND = Symbol.for("lockstep.multipart.upload");

export class Upload {
  readonly [UPLOAD_BRAND] = true;
  readonly data: Blob | ArrayBuffer | ArrayBufferView | string;
  readonly filename: string;
  readonly contentType?: string;
  constructor(data: Blob | ArrayBuffer | ArrayBufferView | string, filename: string, contentType?: string) {
    this.data = data;
    this.filename = filename;
    if (contentType !== undefined) this.contentType = contentType;
  }
}

export type UploadValue = Blob | Upload;

export function isUploadValue(value: unknown): value is Exclude<UploadValue, Blob> {
  if (!value || typeof value !== "object" || value instanceof Blob || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return rec[UPLOAD_BRAND as unknown as keyof typeof rec] === true && typeof rec.filename === "string";
}

export function appendMultipartBody(form: FormData, body: unknown): void {
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (value instanceof Blob) {
      const filename = (value as Blob & { name?: unknown }).name;
      form.append(prefix, value, typeof filename === "string" && filename ? filename : "blob");
      return;
    }
    if (isUploadValue(value)) {
      const blob = value.data instanceof Blob && (!value.contentType || value.data.type === value.contentType)
        ? value.data
        : new Blob([value.data as never], { type: value.contentType ?? "application/octet-stream" });
      form.append(prefix, blob, value.filename);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(prefix, item);
      return;
    }
    if (typeof value === "object") {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        walk(prefix ? `${prefix}[${key}]` : key, inner);
      }
      return;
    }
    form.append(prefix, String(value));
  };
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) walk(key, value);
  }
}
