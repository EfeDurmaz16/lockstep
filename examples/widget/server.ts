import { createServer, type IncomingMessage } from "node:http";

interface User {
  id: string;
  email: string;
  name: string;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export async function startWidgetServer(port = 0): Promise<{ url: string; close: () => Promise<void> }> {
  const users = new Map<string, User>();
  let n = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body?: unknown) => {
      res.statusCode = status;
      if (body === undefined) {
        res.end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };

    try {
      if (req.method === "GET" && url.pathname === "/users") {
        return send(200, [...users.values()]);
      }
      const userMatch = url.pathname.match(/^\/users\/([^/]+)$/);
      if (req.method === "GET" && userMatch?.[1]) {
        const user = users.get(userMatch[1]);
        return user ? send(200, user) : send(404, { error: "not_found" });
      }
      if (req.method === "POST" && url.pathname === "/users") {
        const body = JSON.parse(await readBody(req)) as Partial<User>;
        if (!body.email || !body.name) return send(400, { error: "invalid" });
        n += 1;
        const user: User = { id: `usr_${n}`, email: body.email, name: body.name };
        users.set(user.id, user);
        return send(201, user);
      }
      if (req.method === "PATCH" && userMatch?.[1]) {
        const user = users.get(userMatch[1]);
        if (!user) return send(404, { error: "not_found" });
        const body = JSON.parse(await readBody(req)) as Partial<User>;
        const next = {
          ...user,
          email: body.email ?? user.email,
          name: body.name ?? user.name,
        };
        users.set(user.id, next);
        return send(200, next);
      }
      if (req.method === "DELETE" && userMatch?.[1]) {
        if (!users.delete(userMatch[1])) return send(404, { error: "not_found" });
        return send(204);
      }
      send(404, { error: "not_found" });
    } catch {
      send(500, { error: "server" });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
