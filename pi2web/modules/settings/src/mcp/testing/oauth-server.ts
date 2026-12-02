// A streamable HTTP MCP server behind OAuth for the sign-in tests: protected
// resource and authorization server metadata, dynamic client registration,
// a token endpoint that hands out `good-token`, and the MCP endpoint, which
// answers 401 with a challenge until it sees that token.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface OAuthMcpServer {
  url: string;
  close(): Promise<void>;
  tokenRequests: number;
}

const body = (req: IncomingMessage) => new Promise<string>((resolve) => {
  let text = "";
  req.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
  req.on("end", () => resolve(text));
});

export async function startOAuthMcpServer(): Promise<OAuthMcpServer> {
  let base = "";
  const state = { tokenRequests: 0 };
  const server: Server = createServer((req, res) => {
    void (async () => {
      const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(value));
      };
      const path = new URL(req.url ?? "/", base).pathname;
      const text = await body(req);
      if (path.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
      if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) {
        return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
      }
      if (path === "/register") return json(201, { ...JSON.parse(text || "{}"), client_id: "test-client", token_endpoint_auth_method: "none" });
      if (path === "/token") {
        state.tokenRequests++;
        return json(200, { access_token: "good-token", token_type: "Bearer", expires_in: 3600, refresh_token: "refresh-token" });
      }
      if (path === "/mcp") {
        if (req.headers.authorization !== "Bearer good-token") {
          return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
        }
        if (req.method !== "POST") return json(405, {});
        const message = JSON.parse(text || "{}") as { id?: number; method?: string; params?: { protocolVersion?: string } };
        if (message.id === undefined) {
          res.writeHead(202);
          return res.end();
        }
        if (message.method === "initialize") return json(200, { jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "docs", version: "1.0.0" } } });
        if (message.method === "tools/list") return json(200, { jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "search", description: "Search", inputSchema: { type: "object" } }] } });
        return json(200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
      }
      json(404, {});
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${base}/mcp`,
    get tokenRequests() {
      return state.tokenRequests;
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
