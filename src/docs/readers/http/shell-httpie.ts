// HTTPie: echo '...' | http POST 'url' name:value, or http --form POST 'url' name:value field=value.
import { SHQ, SHQ_NC } from "./patterns.js";
import type { HttpReaderTemplate } from "./types.js";

const COMMAND = String.raw`(?:^|\s)http (?:--[a-z-]+ )*`;

export const SHELL_HTTPIE: HttpReaderTemplate = {
  id: "shell-httpie",
  language: "other",
  require: [String.raw`${COMMAND}(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) `],
  method: { re: String.raw`${COMMAND}([A-Z]+) ` },
  url: { re: String.raw`${COMMAND}[A-Z]+ ${SHQ}` },
  headers: { re: String.raw`^\s+([A-Za-z0-9-]+):(?![=:])(${SHQ_NC}|[^\s'\\]*)`, nameGroup: 1, valueGroup: 2, unescape: "shell-word" },
  body: {
    re: String.raw`^echo ${SHQ} \||http --form [A-Z]+ ${SHQ_NC}((?:[^\n]*\\\n)*[^\n]*)`,
    encoding: "json",
    unescape: "shell-single",
  },
};
