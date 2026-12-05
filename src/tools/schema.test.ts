import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

describe("AppSheet table discovery over MCP", () => {
  let client: Client;
  const fetchTables = vi.fn<typeof fetch>();

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("APPSHEET_APP_ID", "test-app");
    vi.stubEnv("APPSHEET_API_KEY", "test-key");
    vi.stubEnv("APPSHEET_REGION", "eu");
    vi.stubEnv("APPSHEET_TABLES", "");
    vi.stubGlobal("fetch", fetchTables);
    fetchTables.mockReset();

    const { registerSchemaTools } = await import("./schema.js");
    const { registerUtilityTools } = await import("./utility.js");
    const server = new McpServer({ name: "test-server", version: "1" });
    registerSchemaTools(server);
    registerUtilityTools(server);
    client = new Client({ name: "test-client", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function call(name: string, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text: string }[];
    expect(content[0].type).toBe("text");
    return { text: content[0].text, isError: result.isError };
  }

  it("guides an ID-and-key-only client from unknown counts to live tables", async () => {
    const summary = { tableCount: null, tableSource: "unknown", tableDiscovery: expect.stringContaining("appsheet_list_tables") };
    expect(JSON.parse((await call("appsheet_list_apps")).text)[0]).toMatchObject(summary);
    expect(JSON.parse((await call("appsheet_get_app_info")).text)).toMatchObject(summary);
    expect(fetchTables).not.toHaveBeenCalled();

    fetchTables.mockResolvedValue(Response.json({ Tables: [{ id: "123", name: "Order Lines" }, { id: "Stock" }] }));
    expect(JSON.parse((await call("appsheet_list_tables", { app: "default" })).text)).toEqual({
      source: "live", tableCount: 2, tables: ["Order Lines", "Stock"],
    });
    expect(fetchTables).toHaveBeenCalledTimes(1);
    expect(fetchTables).toHaveBeenCalledWith("https://eu.appsheet.com/api/v2/apps/test-app/tables", {
      method: "GET", headers: { ApplicationAccessKey: "test-key" }, redirect: "error",
    });
  });

  it("reports a verified empty live list even with stale configured names", async () => {
    vi.stubEnv("APPSHEET_TABLES", "Old Table");
    fetchTables.mockResolvedValue(Response.json({ Tables: [] }));
    expect(JSON.parse((await call("appsheet_list_tables")).text)).toEqual({
      source: "live", tableCount: 0, tables: [],
    });
  });

  it("labels a configured fallback when live discovery is unavailable", async () => {
    vi.stubEnv("APPSHEET_TABLES", "Orders, Order Lines");
    fetchTables.mockResolvedValue(new Response(null, { status: 503 }));
    const local = { tableCount: 2, tables: ["Orders", "Order Lines"] };
    expect(JSON.parse((await call("appsheet_list_apps")).text)[0]).toMatchObject({ ...local, tableSource: "configured" });
    expect(JSON.parse((await call("appsheet_list_tables")).text)).toEqual({ ...local, source: "configured" });
  });

  it.each([
    ["authentication failure", () => new Response(null, { status: 403 })],
    ["missing metadata", () => Response.json({})],
    ["invalid table entry", () => Response.json({ Tables: [{}] })],
    ["invalid JSON", () => new Response("broken")],
  ] as const)("reports %s as an error when no fallback exists", async (_, response) => {
    fetchTables.mockResolvedValue(response());
    expect((await call("appsheet_list_tables")).isError).toBe(true);
  });
});
