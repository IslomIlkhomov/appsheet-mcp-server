/**
 * Schema Tools — Discover apps, tables, and column structure
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AppSheetClient } from "../client.js";
import { configuredTableSummary, getAppConfig, loadConfig } from "../config.js";

export function registerSchemaTools(server: McpServer): void {
  // ── List Apps ──────────────────────────────────────────────
  server.tool(
    "appsheet_list_apps",
    "List configured apps. Table counts reflect local configuration only. Call appsheet_list_tables for live discovery.",
    {},
    async () => {
      try {
        const config = loadConfig();
        const apps = Object.entries(config.apps).map(([name, app]) => ({
          name,
          appId: app.appId,
          region: app.region,
          ...configuredTableSummary(app),
        }));

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(apps, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // ── List Tables ────────────────────────────────────────────
  server.tool(
    "appsheet_list_tables",
    "Discover live table names for an AppSheet app. Falls back to configured names if live discovery fails.",
    {
      app: z
        .string()
        .optional()
        .describe("App name from config"),
    },
    async ({ app }) => {
      try {
        const config = getAppConfig(app);
        let tables: string[];
        let source = "live";
        try {
          tables = await new AppSheetClient(config).listTables();
        } catch (error) {
          if (!config.tables?.length) throw error;
          tables = config.tables;
          source = "configured";
        }

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ source, tableCount: tables.length, tables }, null, 2),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  // ── Describe Table ─────────────────────────────────────────
  server.tool(
    "appsheet_describe_table",
    "Discover the column structure of an AppSheet table by fetching a sample row. Returns column names and sample values.",
    {
      app: z
        .string()
        .optional()
        .describe("App name from config"),
      table: z.string().describe("Table name to describe"),
    },
    async ({ app, table }) => {
      try {
        const config = getAppConfig(app);
        const client = new AppSheetClient(config);

        // Fetch one row to discover columns
        const rows = await client.find(table);
        const sampleRow = rows[0];

        if (!sampleRow) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Table "${table}" appears to be empty. Cannot infer schema without data.`,
              },
            ],
          };
        }

        const columns = Object.entries(sampleRow).map(([name, value]) => ({
          name,
          sampleValue: value,
          inferredType: inferType(value),
        }));

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  table,
                  columnCount: columns.length,
                  rowCount: rows.length,
                  columns,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );
}

/** Infer a simple type string from a sample value */
function inferType(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string") {
    // Try to detect common AppSheet types
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) return "date/datetime";
    if (/^https?:\/\//.test(value)) return "url";
    if (value.includes("@")) return "email";
    return "text";
  }
  if (Array.isArray(value)) return "list";
  return "object";
}
