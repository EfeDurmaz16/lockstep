// Written for the test in the shape of PagerDuty/pdjs src/events.ts:76 (the server is an option).
export function enqueue(options: { server?: string; type?: string; cdn?: string }) {
  const { server = "events.example.test", type = "event", cdn = "static" } = options;
  let url = `https://${server}/v2/enqueue`;
  if (type === "change") url = `https://${server}/v2/change/enqueue`;
  const logo = `https://${cdn}.cdn.example.com/assets/logo`;
  return { url, logo };
}
