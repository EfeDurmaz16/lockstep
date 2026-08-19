export type ClientMutation =
  | "null_email"
  | "rename_field"
  | "wrong_method"
  | "wrong_path"
  | "drop_content_type";

export interface MutatedFile {
  kind: ClientMutation;
  language: "ts" | "py";
  source: string;
}

export function mutateTs(source: string, kind: ClientMutation): string {
  switch (kind) {
    case "null_email":
      return source.replace(
        "return response.json();",
        `const data = await response.json();
    if (data && typeof data === "object" && "email" in data) data.email = null;
    return data;`,
      );
    case "rename_field":
      return source.replace(
        "return response.json();",
        `const data = await response.json();
    if (data && typeof data === "object" && data.email) {
      data.email_address = data.email;
      delete data.email;
    }
    return data;`,
      );
    case "wrong_method":
      return source.replace('this.request("GET", `/users/${encodeURIComponent(String(params.id))}`)', 'this.request("POST", `/users/${encodeURIComponent(String(params.id))}`)');
    case "wrong_path":
      return source.replaceAll("/users", "/user");
    case "drop_content_type":
      return source.replace('if (body !== undefined) headers["content-type"] = "application/json";', "");
  }
}

export function mutatePy(source: string, kind: ClientMutation): string {
  switch (kind) {
    case "null_email":
      return source.replace(
        "                return json.loads(raw.decode())",
        `                data = json.loads(raw.decode())
                if isinstance(data, dict) and "email" in data:
                    data["email"] = None
                return data`,
      );
    case "rename_field":
      return source.replace(
        "                return json.loads(raw.decode())",
        `                data = json.loads(raw.decode())
                if isinstance(data, dict) and "email" in data:
                    data["email_address"] = data.pop("email")
                return data`,
      );
    case "wrong_method":
      return source.replace(
        '        data = self._request("GET", f"/users/{str(id)}")',
        '        data = self._request("POST", f"/users/{str(id)}")',
      );
    case "wrong_path":
      return source.replaceAll("/users", "/user");
    case "drop_content_type":
      return source.replace('            headers["content-type"] = "application/json"\n', "");
  }
}

export const CLIENT_MUTATIONS: ClientMutation[] = [
  "null_email",
  "rename_field",
  "wrong_method",
  "wrong_path",
  "drop_content_type",
];
