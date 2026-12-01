// @ts-nocheck: a delegation fixture, read as text and never compiled.
// Synthetic. The CLI builds its SDK client in one file and uses it in others.
import Acme from "@acme/sdk";

export class AcmeCliClient extends Acme {
  label = "acme-cli";
}

export function clientFor(token: string) {
  return new AcmeCliClient({ apiKey: token });
}
