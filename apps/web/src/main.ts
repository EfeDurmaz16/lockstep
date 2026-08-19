import { parseOpenApi } from "@engine/parse.js";
import { generateSurfaces } from "@engine/generate.js";

const SAMPLE = `openapi: 3.0.3
info:
  title: Widget
  version: 0.1.0
paths:
  /users:
    get:
      operationId: listUsers
      tags: [users]
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: "#/components/schemas/User"
    post:
      operationId: createUser
      tags: [users]
      requestBody:
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/NewUser"
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/User"
  /users/{id}:
    get:
      operationId: getUser
      tags: [users]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/User"
components:
  schemas:
    User:
      type: object
      required: [id, email, name]
      properties:
        id: { type: string }
        email: { type: string, format: email }
        name: { type: string }
    NewUser:
      type: object
      required: [email, name]
      properties:
        email: { type: string }
        name: { type: string }
`;

const spec = document.querySelector<HTMLTextAreaElement>("#spec");
const out = document.querySelector<HTMLPreElement>("#out");
const analyze = document.querySelector<HTMLButtonElement>("#analyze");
const sample = document.querySelector<HTMLButtonElement>("#sample");

if (!spec || !out || !analyze || !sample) throw new Error("demo nodes missing");

sample.addEventListener("click", () => {
  spec.value = SAMPLE;
  spec.focus();
});

analyze.addEventListener("click", () => {
  try {
    const ir = parseOpenApi("browser", spec.value);
    const files = generateSurfaces(ir).files;
    const preview = files["sdk.ts"]?.split("\n").slice(0, 24).join("\n");
    out.hidden = false;
    out.textContent = JSON.stringify(
      {
        name: ir.name,
        operations: ir.source.operationCount,
        resources: ir.resources.map((resource: { name: string }) => resource.name),
        auth: ir.auth,
        files: Object.keys(files),
        sdkPreview: preview,
      },
      null,
      2,
    );
  } catch (error) {
    out.hidden = false;
    out.textContent = error instanceof Error ? error.message : String(error);
  }
});
