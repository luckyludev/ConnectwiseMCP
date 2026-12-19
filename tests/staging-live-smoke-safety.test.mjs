import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler } from "../src/mcp-handler";
import { beforeAll, describe, expect, it } from "vitest";

import { createMcpServer } from "../src/mcp-server";
import { hasExactReadScope } from "../scripts/staging-token-scope.mjs";

import {
  MAX_SMOKE_RESPONSE_BYTES,
  readBoundedJson,
  readBoundedText,
} from "../scripts/smoke-response.mjs";
import {
  EXPECTED_TOOL_NAMES,
  validateStagingToolCatalog,
  validateStagingToolsListResult,
} from "../scripts/staging-tool-catalog.mjs";
import { bearerResourceMetadata } from "../scripts/www-authenticate.mjs";

let localToolCatalog;

async function loadLocalToolCatalog() {
  const handler = createMcpHandler(() => createMcpServer({}), {
    route: "/mcp",
    corsOptions: false,
    authContext: {
      props: { profileAlias: "TEST", scopes: ["mcp:read"] },
    },
  });
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        Host: "localhost",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    }),
  );
  const event = (await response.text())
    .split("\n")
    .find((line) => line.startsWith("data: "));
  expect(event).toBeDefined();
  return JSON.parse(event.slice("data: ".length)).result.tools;
}

function expectedToolCatalog() {
  return structuredClone(localToolCatalog);
}

beforeAll(async () => {
  localToolCatalog = await loadLocalToolCatalog();
});

describe("staging smoke output safety", () => {
  it("accepts only the exact read-only granted scope", () => {
    expect(hasExactReadScope("mcp:read")).toBe(true);
    for (const scope of [
      undefined,
      null,
      "",
      "mcp:write",
      "mcp:read mcp:write",
      "mcp:write mcp:read",
      "mcp:read mcp:read",
      " mcp:read",
      "mcp:read ",
      ["mcp:read"],
    ]) {
      expect(hasExactReadScope(scope), JSON.stringify(scope)).toBe(false);
    }
  });

  it("requires the exact 41 model-visible and one app-only tool catalog", () => {
    const expected = expectedToolCatalog();
    expect(expected).toHaveLength(42);
    expect(validateStagingToolCatalog(expected)).toBeUndefined();
    expect(
      validateStagingToolsListResult({
        tools: expected,
        nextCursor: "CANARY_UNREAD_PAGE",
      }),
    ).toBe("tools/list pagination is not allowed for the fixed catalog");

    const uploadVisibleToModels = structuredClone(expected);
    uploadVisibleToModels
      .find((tool) => tool.name === "upload_connectwise_image")
      ._meta.ui.visibility.push("model");
    expect(validateStagingToolCatalog(uploadVisibleToModels)).toBe(
      "tools/list does not preserve the app-only upload boundary",
    );

    const uploadWithoutVisibility = structuredClone(expected);
    delete uploadWithoutVisibility.find(
      (tool) => tool.name === "upload_connectwise_image",
    )._meta;
    expect(validateStagingToolCatalog(uploadWithoutVisibility)).toBe(
      "tools/list does not preserve the app-only upload boundary",
    );

    const secondAppOnlyTool = structuredClone(expected);
    secondAppOnlyTool.find((tool) => tool.name === "whoami")._meta = {
      ui: { visibility: ["app"] },
    };
    expect(validateStagingToolCatalog(secondAppOnlyTool)).toBe(
      "tools/list hides an unexpected tool from model clients",
    );
  });

  it("rejects deployed tool annotation drift", () => {
    const representatives = [
      ["whoami", false],
      ["get_service_ticket", true],
      ["create_ticket_note", true],
      ["delete_schedule_entry", true],
    ];
    const annotationNames = [
      "readOnlyHint",
      "destructiveHint",
      "idempotentHint",
      "openWorldHint",
    ];

    for (const [toolName, expectOpenWorld] of representatives) {
      const baseline = expectedToolCatalog();
      const baselineTool = baseline.find((tool) => tool.name === toolName);
      expect(baselineTool.annotations.openWorldHint).toBe(expectOpenWorld);

      for (const annotationName of annotationNames) {
        const flipped = structuredClone(baseline);
        const flippedTool = flipped.find((tool) => tool.name === toolName);
        flippedTool.annotations[annotationName] =
          !flippedTool.annotations[annotationName];
        expect(validateStagingToolCatalog(flipped)).toBe(
          `tools/list annotations drifted for ${toolName}`,
        );

        const missing = structuredClone(baseline);
        delete missing.find((tool) => tool.name === toolName).annotations[
          annotationName
        ];
        expect(validateStagingToolCatalog(missing)).toBe(
          `tools/list annotations drifted for ${toolName}`,
        );
      }
    }
  });

  it("rejects caller-controlled routing and other input-schema drift", () => {
    const cases = [
      ["whoami", "profileAlias"],
      ["get_service_ticket", "host"],
      ["call_connectwise", "method"],
      ["call_connectwise", "path"],
      ["call_connectwise", "body"],
      ["upload_connectwise_image", "url"],
    ];
    for (const [toolName, property] of cases) {
      const catalog = structuredClone(expectedToolCatalog());
      const tool = catalog.find((entry) => entry.name === toolName);
      const properties =
        tool.inputSchema.properties ?? tool.inputSchema.oneOf[0].properties;
      properties[property] = { type: "string" };
      expect(validateStagingToolCatalog(catalog)).toBe(
        `tools/list input schema drifted for ${toolName}`,
      );
    }

    const missingSchema = structuredClone(expectedToolCatalog());
    delete missingSchema.find((tool) => tool.name === "whoami").inputSchema;
    expect(validateStagingToolCatalog(missingSchema)).toBe(
      "tools/list exposes an invalid input schema for whoami",
    );

    for (const keyword of ["additionalProperties", "unevaluatedProperties"]) {
      for (const value of [true, {}]) {
        const permissive = structuredClone(expectedToolCatalog());
        permissive.find((tool) => tool.name === "whoami").inputSchema[keyword] =
          value;
        expect(validateStagingToolCatalog(permissive)).toBe(
          "tools/list input schema drifted for whoami",
        );
      }
    }

    const patterned = structuredClone(expectedToolCatalog());
    patterned.find(
      (tool) => tool.name === "whoami",
    ).inputSchema.patternProperties = { ".*": {} };
    expect(validateStagingToolCatalog(patterned)).toBe(
      "tools/list input schema drifted for whoami",
    );

    const broadenedRoute = structuredClone(expectedToolCatalog());
    broadenedRoute.find(
      (tool) => tool.name === "call_connectwise",
    ).inputSchema.oneOf[0].properties.route = { type: "string" };
    expect(validateStagingToolCatalog(broadenedRoute)).toBe(
      "tools/list input schema drifted for call_connectwise",
    );
  });

  it("keeps the local MCP catalog aligned with the staging schema contract", () => {
    expect(
      validateStagingToolsListResult({ tools: localToolCatalog }),
    ).toBeUndefined();
  });

  it("reads bounded response bodies and parses JSON", async () => {
    const response = new Response(JSON.stringify({ ok: true }));
    await expect(readBoundedJson(response, {})).resolves.toEqual({ ok: true });
  });

  it("parses the Bearer resource metadata parameter without crossing challenges", () => {
    const metadata =
      "https://worker.example/.well-known/oauth-protected-resource/mcp";
    expect(
      bearerResourceMetadata(
        `Basic realm="other", bearer realm="mcp", resource_metadata = "${metadata}"`,
      ),
    ).toBe(metadata);
    expect(
      bearerResourceMetadata(`BEARER resource_metadata="${metadata}"`),
    ).toBe(metadata);
    expect(
      bearerResourceMetadata(
        `Bearer realm="alpha, Basic decoy", resource_metadata="${metadata}"`,
      ),
    ).toBe(metadata);
    expect(
      bearerResourceMetadata(
        `Bearer realm="one", Bearer resource_metadata="${metadata}"`,
      ),
    ).toBe(metadata);

    for (const header of [
      null,
      `Bearer xresource_metadata="${metadata}"`,
      `Basic resource_metadata="${metadata}", Bearer realm="mcp"`,
      `Basic realm="x, Bearer fake", resource_metadata="${metadata}", Digest realm="d"`,
      `Bearer resource_metadata=${metadata}`,
      `Bearer, resource_metadata="${metadata}"`,
      `Bearer resource_metadata=bogus, resource_metadata="${metadata}"`,
      `Bearer resource_metadata="${metadata}"junk`,
      `Bearer scope="a", scope="b", resource_metadata="${metadata}"`,
      `Digest nonsense@@, Bearer resource_metadata="${metadata}"`,
      `Bearer resource_metadata="${metadata}", resource_metadata="${metadata}"`,
    ]) {
      expect(bearerResourceMetadata(header)).toBeNull();
    }
  });

  it("rejects and cancels declared or streamed oversized response bodies", async () => {
    let declaredCancelled = false;
    const declared = new Response(
      new ReadableStream({
        cancel() {
          declaredCancelled = true;
        },
      }),
      {
        headers: { "Content-Length": String(MAX_SMOKE_RESPONSE_BYTES + 1) },
      },
    );
    await expect(readBoundedText(declared)).rejects.toThrow(
      "response_too_large",
    );
    expect(declaredCancelled).toBe(true);

    const streamed = new Response("x".repeat(MAX_SMOKE_RESPONSE_BYTES + 1));
    await expect(readBoundedText(streamed)).rejects.toThrow(
      "response_too_large",
    );
  });

  it("fails no-browser runs before emitting configuration or OAuth data", () => {
    const canary = "CANARY_STATE_CLIENT_SECRET_MEMBER_DATA";
    const run = spawnSync(
      process.execPath,
      [new URL("../scripts/staging-live-smoke.mjs", import.meta.url).pathname],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SMOKE_NO_BROWSER: "1",
          SMOKE_BASE_URL: `https://${canary}.invalid`,
          SMOKE_ACCESS_TOKEN: "",
        },
      },
    );
    const output = `${run.stdout}${run.stderr}`;
    expect(run.status).toBe(1);
    expect(output).toBe(
      "[smoke] FAIL browser launch disabled; provide an approved access token instead\n",
    );
    expect(output).not.toContain(canary);
  });

  it("rejects unsafe targets before transmitting a supplied token", async () => {
    const canary = "CANARY_BEARER_MUST_NOT_BE_SENT";
    let requests = 0;
    const mock = createServer((_request, response) => {
      requests += 1;
      response.end("{}");
    });
    await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${mock.address().port}`;

    const child = spawn(
      process.execPath,
      [new URL("../scripts/staging-live-smoke.mjs", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          SMOKE_BASE_URL: baseUrl,
          SMOKE_EXPECT_RESOURCE: `${baseUrl}/mcp`,
          SMOKE_ALLOW_INSECURE_LOCALHOST: "",
          SMOKE_ACCESS_TOKEN: canary,
        },
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const exitCode = await new Promise((resolve) =>
      child.once("close", resolve),
    );
    await new Promise((resolve) => mock.close(resolve));

    expect(exitCode).toBe(1);
    expect(requests).toBe(0);
    expect(output).toBe(
      "[smoke] FAIL SMOKE_BASE_URL must be a canonical HTTPS origin\n",
    );
    expect(output).not.toContain(canary);
    expect(output).not.toContain(baseUrl);
  });

  it.each([
    ["https://example.invalid/path", "https://example.invalid/mcp"],
    ["https://user@example.invalid", "https://example.invalid/mcp"],
    ["https://example.invalid?query=1", "https://example.invalid/mcp"],
  ])("rejects a non-origin base URL (%s)", (baseUrl, expectedResource) => {
    const run = spawnSync(
      process.execPath,
      [new URL("../scripts/staging-live-smoke.mjs", import.meta.url).pathname],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SMOKE_BASE_URL: baseUrl,
          SMOKE_EXPECT_RESOURCE: expectedResource,
          SMOKE_ACCESS_TOKEN: "CANARY_TOKEN",
        },
      },
    );
    expect(run.status).toBe(1);
    expect(`${run.stdout}${run.stderr}`).toBe(
      "[smoke] FAIL SMOKE_BASE_URL must be a canonical HTTPS origin\n",
    );
  });

  it("requires an independently configured resource for custom targets", () => {
    const run = spawnSync(
      process.execPath,
      [new URL("../scripts/staging-live-smoke.mjs", import.meta.url).pathname],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SMOKE_BASE_URL: "https://staging.example.invalid",
          SMOKE_EXPECT_RESOURCE: "",
          SMOKE_ACCESS_TOKEN: "CANARY_TOKEN",
        },
      },
    );
    expect(run.status).toBe(1);
    expect(`${run.stdout}${run.stderr}`).toBe(
      "[smoke] FAIL SMOKE_EXPECT_RESOURCE is required with a non-default base URL\n",
    );
  });

  it.each([
    ["SMOKE_EXPECT_MEMBER_ID", "0", "must be a positive integer"],
    ["SMOKE_BOARD_ID", "1.5", "must be a positive integer"],
    ["SMOKE_TICKET_ID", "0", "must be a positive integer"],
    ["SMOKE_LOGIN_TIMEOUT_MS", "999", "is outside the allowed range"],
  ])(
    "rejects invalid bounded numeric configuration for %s",
    (name, value, error) => {
      const run = spawnSync(
        process.execPath,
        [
          new URL("../scripts/staging-live-smoke.mjs", import.meta.url)
            .pathname,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            SMOKE_ACCESS_TOKEN: "CANARY_TOKEN",
            SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
            SMOKE_TICKET_ID: "1234",
            SMOKE_EXPECT_MEMBER_ID: "149",
            SMOKE_BOARD_ID: "32",
            [name]: value,
          },
        },
      );
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toBe(
        `[smoke] FAIL ${name} ${error}\n`,
      );
    },
  );

  it.each([
    [
      { SMOKE_EXPECT_PROFILE_ALIAS: "", SMOKE_TICKET_ID: "1234" },
      "SMOKE_EXPECT_PROFILE_ALIAS must be a valid mapped profile alias",
    ],
    [
      { SMOKE_EXPECT_PROFILE_ALIAS: "bad-alias", SMOKE_TICKET_ID: "1234" },
      "SMOKE_EXPECT_PROFILE_ALIAS must be a valid mapped profile alias",
    ],
    [
      { SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE", SMOKE_TICKET_ID: "" },
      "SMOKE_TICKET_ID is required",
    ],
    [
      {
        SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
        SMOKE_TICKET_ID: "1234",
        SMOKE_EXPECT_MEMBER_ID: "",
      },
      "SMOKE_EXPECT_MEMBER_ID is required",
    ],
    [
      {
        SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
        SMOKE_TICKET_ID: "1234",
        SMOKE_EXPECT_MEMBER_ID: "149",
        SMOKE_BOARD_ID: "",
      },
      "SMOKE_BOARD_ID is required",
    ],
  ])("requires explicit approved smoke targets", (overrides, error) => {
    const run = spawnSync(
      process.execPath,
      [new URL("../scripts/staging-live-smoke.mjs", import.meta.url).pathname],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SMOKE_ACCESS_TOKEN: "CANARY_TOKEN",
          ...overrides,
        },
      },
    );
    expect(run.status).toBe(1);
    expect(`${run.stdout}${run.stderr}`).toBe(`[smoke] FAIL ${error}\n`);
  });

  it.each([
    [
      "2026-02-30",
      "2026-03-01",
      "SMOKE_SCHEDULE_START_DATE must be a valid YYYY-MM-DD date",
    ],
    [
      "2026-9-01",
      "2026-09-02",
      "SMOKE_SCHEDULE_START_DATE must be a valid YYYY-MM-DD date",
    ],
    [
      "2026-09-03",
      "2026-09-02",
      "SMOKE_SCHEDULE_END_DATE must not precede SMOKE_SCHEDULE_START_DATE",
    ],
    [
      "2026-09-01",
      "2026-09-08",
      "smoke schedule range must not exceed 7 days inclusive",
    ],
  ])(
    "rejects an unsafe schedule range (%s through %s)",
    (startDate, endDate, error) => {
      const run = spawnSync(
        process.execPath,
        [
          new URL("../scripts/staging-live-smoke.mjs", import.meta.url)
            .pathname,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            SMOKE_ACCESS_TOKEN: "CANARY_TOKEN",
            SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
            SMOKE_TICKET_ID: "1234",
            SMOKE_EXPECT_MEMBER_ID: "149",
            SMOKE_BOARD_ID: "32",
            SMOKE_SCHEDULE_START_DATE: startDate,
            SMOKE_SCHEDULE_END_DATE: endDate,
          },
        },
      );
      expect(run.status).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toBe(`[smoke] FAIL ${error}\n`);
    },
  );

  it("requires both approved schedule-range dates", () => {
    const run = spawnSync(
      process.execPath,
      [new URL("../scripts/staging-live-smoke.mjs", import.meta.url).pathname],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SMOKE_ACCESS_TOKEN: "CANARY_TOKEN",
          SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
          SMOKE_TICKET_ID: "1234",
          SMOKE_EXPECT_MEMBER_ID: "149",
          SMOKE_BOARD_ID: "32",
          SMOKE_SCHEDULE_START_DATE: "2026-09-01",
          SMOKE_SCHEDULE_END_DATE: "",
        },
      },
    );
    expect(run.status).toBe(1);
    expect(`${run.stdout}${run.stderr}`).toBe(
      "[smoke] FAIL SMOKE_SCHEDULE_START_DATE and SMOKE_SCHEDULE_END_DATE are required\n",
    );
  });

  it("rejects discovery redirects without following them", async () => {
    const canary = "CANARY_REDIRECT_TARGET_AND_TOKEN";
    let redirectedRequests = 0;
    let baseUrl = "";
    const mock = createServer((request, response) => {
      if (request.url === "/.well-known/oauth-protected-resource") {
        response.statusCode = 302;
        response.setHeader("Location", `${baseUrl}/redirected-${canary}`);
        response.end();
        return;
      }
      redirectedRequests += 1;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ resource: `${baseUrl}/mcp` }));
    });
    await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${mock.address().port}`;

    const child = spawn(
      process.execPath,
      [new URL("../scripts/staging-live-smoke.mjs", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          SMOKE_BASE_URL: baseUrl,
          SMOKE_EXPECT_RESOURCE: `${baseUrl}/mcp`,
          NODE_ENV: "test",
          SMOKE_ALLOW_INSECURE_LOCALHOST: "1",
          SMOKE_ACCESS_TOKEN: canary,
          SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
          SMOKE_TICKET_ID: "1234",
          SMOKE_EXPECT_MEMBER_ID: "149",
          SMOKE_BOARD_ID: "32",
          SMOKE_SCHEDULE_START_DATE: "2026-09-01",
          SMOKE_SCHEDULE_END_DATE: "2026-09-07",
        },
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const killTimer = setTimeout(() => child.kill("SIGKILL"), 4_000);
    const exitCode = await new Promise((resolve) =>
      child.once("close", resolve),
    );
    clearTimeout(killTimer);
    await new Promise((resolve) => mock.close(resolve));

    expect(exitCode).toBe(1);
    expect(redirectedRequests).toBe(0);
    expect(output).toBe(
      "[smoke] FAIL protected-resource discovery failed (302)\n",
    );
    expect(output).not.toContain(canary);
    expect(output).not.toContain(baseUrl);
  });

  it("keeps successful mocked live-flow output free of response data", async () => {
    const canary = "CANARY_SECRET_MEMBER_AND_CONNECTWISE_DATA";
    const smokePath = new URL(
      "../scripts/staging-live-smoke.mjs",
      import.meta.url,
    );
    const toolCatalog = expectedToolCatalog();
    expect(toolCatalog).toHaveLength(42);

    let baseUrl = "";
    let capturedWhoamiArguments;
    let capturedTicketArguments;
    const capturedStatusArguments = [];
    let capturedScheduleArguments;
    let rejectedPostInitializeRequests = 0;
    const mcpMethodsByAuthorization = new Map();
    const mcpIdsByAuthorization = new Map();
    const mock = createServer(async (request, response) => {
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/.well-known/oauth-protected-resource") {
        response.end(JSON.stringify({ resource: `${baseUrl}/mcp` }));
        return;
      }
      if (request.url === "/mcp" && !request.headers.authorization) {
        response.statusCode = 401;
        response.setHeader(
          "WWW-Authenticate",
          `Basic realm="staging", bearer realm="mcp", resource_metadata = "${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
        );
        response.end("{}");
        return;
      }

      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const authorization = request.headers.authorization;
      const methods = mcpMethodsByAuthorization.get(authorization) ?? [];
      methods.push(payload.method);
      mcpMethodsByAuthorization.set(authorization, methods);
      if (payload.id !== undefined) {
        const ids = mcpIdsByAuthorization.get(authorization) ?? [];
        ids.push(payload.id);
        mcpIdsByAuthorization.set(authorization, ids);
      }
      const rejectedInitializeTokens = new Set([
        "Bearer MALFORMED_INIT_CANARY",
        "Bearer UNSUPPORTED_INIT_CANARY",
        "Bearer INVALID_ENVELOPE_CANARY",
        "Bearer ERROR_INIT_CANARY",
        "Bearer WRONG_ID_CANARY",
        "Bearer NO_TOOLS_CAPABILITY_CANARY",
      ]);
      if (
        payload.method !== "initialize" &&
        rejectedInitializeTokens.has(authorization)
      ) {
        rejectedPostInitializeRequests += 1;
      }
      if (payload.method === "initialize") {
        response.setHeader("Mcp-Session-Id", "safe-session");
        if (authorization === "Bearer ERROR_INIT_CANARY") {
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: payload.id,
              error: { code: -32603, message: "SERVER_DATA_CANARY" },
            }),
          );
          return;
        }
        response.end(
          JSON.stringify({
            jsonrpc:
              authorization === "Bearer INVALID_ENVELOPE_CANARY"
                ? "1.0"
                : "2.0",
            id:
              authorization === "Bearer WRONG_ID_CANARY"
                ? payload.id + 1
                : payload.id,
            result:
              authorization === "Bearer MALFORMED_INIT_CANARY"
                ? {}
                : {
                    protocolVersion:
                      authorization === "Bearer UNSUPPORTED_INIT_CANARY"
                        ? "1900-01-01"
                        : "2025-06-18",
                    capabilities:
                      authorization === "Bearer NO_TOOLS_CAPABILITY_CANARY"
                        ? {}
                        : { tools: {} },
                    serverInfo: {
                      name:
                        authorization === "Bearer UNSUPPORTED_INIT_CANARY"
                          ? "SERVER_DATA_CANARY"
                          : "connectwise-mcp-v2",
                      version: "test",
                    },
                  },
          }),
        );
        return;
      }
      if (payload.method === "tools/list") {
        if (authorization === "Bearer LIST_ERROR_CANARY") {
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: payload.id,
              error: { code: -32603, message: "BUSINESS_DATA_CANARY" },
            }),
          );
          return;
        }
        response.end(
          JSON.stringify({
            jsonrpc:
              authorization === "Bearer LIST_JSONRPC_CANARY" ? "1.0" : "2.0",
            id:
              authorization === "Bearer LIST_WRONG_ID_CANARY"
                ? payload.id + 1
                : payload.id,
            result:
              authorization === "Bearer LIST_MALFORMED_CANARY"
                ? {}
                : {
                    tools: toolCatalog,
                    ...(authorization === "Bearer PAGINATED_CANARY"
                      ? { nextCursor: "CANARY_UNREAD_PAGE" }
                      : {}),
                  },
          }),
        );
        return;
      }
      if (payload.method === "tools/call") {
        let data;
        let gate;
        if (payload.params.name === "whoami") {
          gate = "WHOAMI";
          capturedWhoamiArguments = payload.params.arguments;
          data = {
            profileAlias:
              authorization === "Bearer PROFILE_MISMATCH_CANARY"
                ? "WRONG_PROFILE"
                : "TEST_PROFILE",
          };
        } else if (payload.params.name === "get_service_ticket") {
          gate = "TICKET";
          capturedTicketArguments = payload.params.arguments;
          data = {
            id: 1234,
            status: "New",
            ...(authorization === "Bearer TICKET_PROJECTION_CANARY"
              ? { summary: canary }
              : {}),
          };
        } else if (payload.params.name === "get_my_member") {
          gate = "MEMBER";
          if (authorization === "Bearer MEMBER_NESTED_CANARY") {
            data = { member: { id: 2468, firstName: canary } };
          } else {
            data = {
              id: 2468,
              name: "Test Member",
              firstName: "Test",
              lastName: "Member",
              email: "test@example.invalid",
              phone: "555-0100",
              status: { id: 1, name: "Active" },
              ...(authorization === "Bearer MEMBER_EXTRA_CANARY"
                ? { securityRole: canary }
                : {}),
            };
          }
        } else if (
          payload.params.arguments.route === "service.boards.statuses"
        ) {
          gate = "STATUSES";
          capturedStatusArguments.push(payload.params.arguments);
          const statusRows = [
            {
              id: 1,
              name: "New",
              description: "New ticket",
              rank: 1,
              ...(authorization === "Bearer STATUSES_EXTRA_CANARY"
                ? { escalationStatus: canary }
                : {}),
            },
          ];
          if (authorization === "Bearer STATUSES_OVERSIZED_CANARY") {
            data = Array.from({ length: 51 }, (_, index) => ({
              id: index + 1,
              name: `Status ${index + 1}`,
            }));
          } else {
            data =
              authorization === "Bearer STATUSES_WRAPPED_CANARY"
                ? { items: statusRows }
                : statusRows;
          }
        } else {
          gate = "SCHEDULE";
          capturedScheduleArguments = payload.params.arguments;
          const scheduleRows = [
            {
              id: 2,
              member: {
                id:
                  authorization === "Bearer SCHEDULE_WRONG_MEMBER_CANARY"
                    ? 2469
                    : 2468,
                name: "Test Member",
              },
              start:
                authorization === "Bearer SCHEDULE_OUT_OF_RANGE_CANARY"
                  ? "2026-09-08T09:00:00Z"
                  : "2026-09-01T09:00+0100",
              end:
                authorization === "Bearer SCHEDULE_OUT_OF_RANGE_CANARY"
                  ? "2026-09-08T10:00:00Z"
                  : "2026-09-01T10:00+0100",
              name: "Approved smoke entry",
              hours: 1,
              done: false,
              type: { name: "Appointment" },
              status: { id: 1 },
              ...(authorization === "Bearer SCHEDULE_EXTRA_CANARY"
                ? { notes: canary }
                : {}),
            },
          ];
          if (authorization === "Bearer SCHEDULE_UNORDERED_CANARY") {
            data = [
              {
                ...scheduleRows[0],
                id: 3,
                start: "2026-09-02T09:00:00Z",
                end: "2026-09-02T10:00:00Z",
              },
              scheduleRows[0],
            ];
          } else if (
            authorization === "Bearer SCHEDULE_OFFSET_UNORDERED_CANARY"
          ) {
            data = [
              {
                ...scheduleRows[0],
                id: 3,
                start: "2026-09-01T10:00:00-05:00",
                end: "2026-09-01T11:00:00-05:00",
              },
              {
                ...scheduleRows[0],
                start: "2026-09-01T11:00:00+05:00",
                end: "2026-09-01T12:00:00+05:00",
              },
            ];
          } else if (authorization === "Bearer SCHEDULE_OVERSIZED_CANARY") {
            data = Array.from({ length: 21 }, (_, index) => ({
              ...scheduleRows[0],
              id: index + 1,
            }));
          } else {
            data = scheduleRows;
          }
        }
        const malformed = authorization === `Bearer ${gate}_MALFORMED_CANARY`;
        const wrongId = authorization === `Bearer ${gate}_WRONG_ID_CANARY`;
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: wrongId ? payload.id + 1 : payload.id,
            result: malformed
              ? { content: "BUSINESS_DATA_CANARY" }
              : {
                  content: [
                    { type: "text", text: JSON.stringify(data) },
                    ...(gate === "TICKET" &&
                    authorization === "Bearer TICKET_EXTRA_CONTENT_CANARY"
                      ? [
                          {
                            type: "image",
                            data: "Q0FOQVJZ",
                            mimeType: "image/png",
                          },
                        ]
                      : []),
                  ],
                  ...(gate === "TICKET" &&
                  authorization === "Bearer TICKET_STRUCTURED_CANARY"
                    ? { structuredContent: { secret: canary } }
                    : {}),
                },
          }),
        );
        return;
      }
      response.end(JSON.stringify({ jsonrpc: "2.0", result: {} }));
    });
    await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${mock.address().port}`;

    const suppliedToken = [
      Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString(
        "base64url",
      ),
      Buffer.from(JSON.stringify({ scope: "mcp:read mcp:write" })).toString(
        "base64url",
      ),
      "unsigned",
    ].join(".");
    const smokeEnv = {
      ...process.env,
      SMOKE_BASE_URL: baseUrl,
      SMOKE_EXPECT_RESOURCE: `${baseUrl}/mcp`,
      NODE_ENV: "test",
      SMOKE_ALLOW_INSECURE_LOCALHOST: "1",
      SMOKE_ACCESS_TOKEN: suppliedToken,
      SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
      SMOKE_TICKET_ID: "1234",
      SMOKE_EXPECT_MEMBER_ID: "2468",
      SMOKE_BOARD_ID: "64",
      SMOKE_SCHEDULE_START_DATE: "2026-09-01",
      SMOKE_SCHEDULE_END_DATE: "2026-09-07",
    };
    const child = spawn(process.execPath, [smokePath.pathname], {
      env: smokeEnv,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const exitCode = await new Promise((resolve) =>
      child.once("close", resolve),
    );

    const paginatedChild = spawn(process.execPath, [smokePath.pathname], {
      env: { ...smokeEnv, SMOKE_ACCESS_TOKEN: "PAGINATED_CANARY" },
    });
    let paginatedOutput = "";
    paginatedChild.stdout.on("data", (chunk) => (paginatedOutput += chunk));
    paginatedChild.stderr.on("data", (chunk) => (paginatedOutput += chunk));
    const paginatedExitCode = await new Promise((resolve) =>
      paginatedChild.once("close", resolve),
    );

    const runSmoke = async (accessToken) => {
      const rejectedChild = spawn(process.execPath, [smokePath.pathname], {
        env: { ...smokeEnv, SMOKE_ACCESS_TOKEN: accessToken },
      });
      let rejectedOutput = "";
      rejectedChild.stdout.on("data", (chunk) => (rejectedOutput += chunk));
      rejectedChild.stderr.on("data", (chunk) => (rejectedOutput += chunk));
      const rejectedExitCode = await new Promise((resolve) =>
        rejectedChild.once("close", resolve),
      );
      return { exitCode: rejectedExitCode, output: rejectedOutput };
    };
    const malformedInitialize = await runSmoke("MALFORMED_INIT_CANARY");
    const unsupportedInitialize = await runSmoke("UNSUPPORTED_INIT_CANARY");
    const invalidEnvelope = await runSmoke("INVALID_ENVELOPE_CANARY");
    const errorInitialize = await runSmoke("ERROR_INIT_CANARY");
    const wrongIdInitialize = await runSmoke("WRONG_ID_CANARY");
    const noToolsCapability = await runSmoke("NO_TOOLS_CAPABILITY_CANARY");
    const invalidListRuns = await Promise.all(
      ["LIST_JSONRPC", "LIST_WRONG_ID", "LIST_ERROR", "LIST_MALFORMED"].map(
        async (fault) => [fault, await runSmoke(`${fault}_CANARY`)],
      ),
    );
    const invalidCallRuns = await Promise.all(
      ["WHOAMI", "TICKET", "MEMBER", "STATUSES", "SCHEDULE"].flatMap((gate) =>
        ["WRONG_ID", "MALFORMED"].map(async (fault) => [
          gate,
          fault,
          await runSmoke(`${gate}_${fault}_CANARY`),
        ]),
      ),
    );
    const [
      profileMismatch,
      ticketProjection,
      ticketExtraContent,
      ticketStructuredContent,
    ] = await Promise.all([
      runSmoke("PROFILE_MISMATCH_CANARY"),
      runSmoke("TICKET_PROJECTION_CANARY"),
      runSmoke("TICKET_EXTRA_CONTENT_CANARY"),
      runSmoke("TICKET_STRUCTURED_CANARY"),
    ]);
    const projectionFailures = await Promise.all(
      [
        "MEMBER_NESTED",
        "MEMBER_EXTRA",
        "STATUSES_WRAPPED",
        "STATUSES_EXTRA",
        "STATUSES_OVERSIZED",
        "SCHEDULE_WRONG_MEMBER",
        "SCHEDULE_OUT_OF_RANGE",
        "SCHEDULE_UNORDERED",
        "SCHEDULE_OFFSET_UNORDERED",
        "SCHEDULE_EXTRA",
        "SCHEDULE_OVERSIZED",
      ].map(async (fault) => [fault, await runSmoke(`${fault}_CANARY`)]),
    );
    await new Promise((resolve) => mock.close(resolve));

    for (const rejected of [
      malformedInitialize,
      unsupportedInitialize,
      invalidEnvelope,
      errorInitialize,
      wrongIdInitialize,
      noToolsCapability,
    ]) {
      expect(rejected.exitCode).toBe(1);
      expect(rejected.output).toContain("FAIL MCP initialize failed (200)");
      expect(rejected.output).not.toContain("MCP session established");
      expect(rejected.output).not.toContain("INIT_CANARY");
      expect(rejected.output).not.toContain("SERVER_DATA_CANARY");
      expect(rejected.output).not.toContain(baseUrl);
    }
    expect(rejectedPostInitializeRequests).toBe(0);

    for (const [fault, rejected] of invalidListRuns) {
      expect(rejected.exitCode).toBe(1);
      expect(rejected.output).toContain("FAIL tools/list failed");
      expect(rejected.output).not.toContain("BUSINESS_DATA_CANARY");
      expect(rejected.output).not.toContain(fault);
      expect(rejected.output).not.toContain(baseUrl);
      expect(mcpMethodsByAuthorization.get(`Bearer ${fault}_CANARY`)).toEqual([
        "initialize",
        "notifications/initialized",
        "tools/list",
      ]);
    }

    const expectedCallMethods = {
      WHOAMI: ["tools/call"],
      TICKET: ["tools/call", "tools/call"],
      MEMBER: ["tools/call", "tools/call", "tools/call"],
      STATUSES: ["tools/call", "tools/call", "tools/call", "tools/call"],
      SCHEDULE: [
        "tools/call",
        "tools/call",
        "tools/call",
        "tools/call",
        "tools/call",
      ],
    };
    for (const [gate, fault, rejected] of invalidCallRuns) {
      expect(rejected.exitCode).toBe(1);
      expect(rejected.output).toContain("failed (invalid_mcp_response)");
      expect(rejected.output).not.toContain("BUSINESS_DATA_CANARY");
      expect(rejected.output).not.toContain(canary);
      expect(rejected.output).not.toContain(`${gate}_${fault}_CANARY`);
      expect(rejected.output).not.toContain(baseUrl);
      expect(
        mcpMethodsByAuthorization.get(`Bearer ${gate}_${fault}_CANARY`),
      ).toEqual([
        "initialize",
        "notifications/initialized",
        "tools/list",
        ...expectedCallMethods[gate],
      ]);
    }

    expect(profileMismatch.exitCode).toBe(1);
    expect(profileMismatch.output).toContain("FAIL whoami profile mismatch");
    expect(profileMismatch.output).not.toContain("WRONG_PROFILE");
    expect(profileMismatch.output).not.toContain(baseUrl);
    expect(ticketProjection.exitCode).toBe(1);
    expect(ticketProjection.output).toContain(
      "FAIL get_service_ticket returned an invalid projection",
    );
    expect(ticketProjection.output).not.toContain(canary);
    expect(ticketProjection.output).not.toContain(baseUrl);

    for (const rejected of [ticketExtraContent, ticketStructuredContent]) {
      expect(rejected.exitCode).toBe(1);
      expect(rejected.output).toContain(
        "FAIL get_service_ticket failed (invalid_tool_content)",
      );
      expect(rejected.output).not.toContain(canary);
      expect(rejected.output).not.toContain(baseUrl);
    }

    for (const [fault, rejected] of projectionFailures) {
      expect(rejected.exitCode).toBe(1);
      expect(rejected.output).toContain(
        fault.startsWith("MEMBER")
          ? "FAIL get_my_member returned an invalid projection or identity"
          : fault.startsWith("STATUSES")
            ? "FAIL board statuses returned an invalid bounded projection"
            : "FAIL schedule.entries.byMember returned an invalid bounded projection",
      );
      expect(rejected.output).not.toContain(canary);
      expect(rejected.output).not.toContain(fault);
      expect(rejected.output).not.toContain(baseUrl);
    }

    expect(paginatedExitCode).toBe(1);
    expect(paginatedOutput).toContain(
      "FAIL tools/list pagination is not allowed for the fixed catalog",
    );
    expect(paginatedOutput).not.toContain("CANARY_UNREAD_PAGE");
    expect(paginatedOutput).not.toContain("PAGINATED_CANARY");
    expect(exitCode).toBe(0);
    expect(mcpIdsByAuthorization.get(`Bearer ${suppliedToken}`)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(capturedWhoamiArguments).toEqual({});
    expect(capturedTicketArguments).toEqual({ ticketId: 1234 });
    expect(capturedStatusArguments.length).toBeGreaterThan(0);
    for (const statusArguments of capturedStatusArguments) {
      expect(statusArguments).toEqual({
        route: "service.boards.statuses",
        boardId: 64,
      });
    }
    expect(capturedScheduleArguments).toEqual({
      route: "schedule.entries.byMember",
      startDate: "2026-09-01",
      endDate: "2026-09-07",
    });
    expect(output).toContain(
      "tools/list ok (42 registered; 41 model-visible, 1 app-only)",
    );
    expect(output).toContain(
      "PASS: supplied-token read-only staging subset passed (OAuth login and token issuance not tested).",
    );
    expect(output).toContain(
      "using supplied access token; skipping DCR, consent, and Entra login",
    );
    expect(output).toContain(
      "supplied token scope not independently verified; interactive exact-scope gate remains required",
    );
    expect(output).not.toContain(
      "token response did not grant exactly mcp:read",
    );
    expect(output).toContain(
      "Manual staging acceptance checklist remains required.",
    );
    expect(output).not.toContain("fully operational");
    expect(output).not.toContain(suppliedToken);
    expect(output).not.toContain(canary);
    expect(output).not.toContain(baseUrl);
    expect(output).not.toContain("safe-session");
  }, 10_000);

  it("keeps the mocked OAuth flow free of client and authorization values", async () => {
    const smokePath = new URL(
      "../scripts/staging-live-smoke.mjs",
      import.meta.url,
    );
    const toolCatalog = expectedToolCatalog();
    const canaries = {
      clientId: "CANARY_CLIENT_ID",
      clientSecret: "CANARY_CLIENT_SECRET",
      code: "CANARY_AUTHORIZATION_CODE",
      token: "CANARY_ACCESS_TOKEN",
      business: "CANARY_CONNECTWISE_DATA",
    };
    let capturedState = "";
    let baseUrl = "";

    const mock = createServer(async (request, response) => {
      response.setHeader("Content-Type", "application/json");
      const requestUrl = new URL(request.url, baseUrl);
      if (requestUrl.pathname === "/capture") {
        capturedState = requestUrl.searchParams.get("state") ?? "";
        response.end("{}");
        return;
      }
      if (requestUrl.pathname === "/.well-known/oauth-protected-resource") {
        response.end(JSON.stringify({ resource: `${baseUrl}/mcp` }));
        return;
      }
      if (requestUrl.pathname === "/mcp" && !request.headers.authorization) {
        response.statusCode = 401;
        response.setHeader(
          "WWW-Authenticate",
          `Basic realm="staging", bearer realm="mcp", resource_metadata = "${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
        );
        response.end("{}");
        return;
      }
      if (requestUrl.pathname === "/oauth/register") {
        response.end(
          JSON.stringify({
            client_id: canaries.clientId,
            client_secret: canaries.clientSecret,
          }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      if (requestUrl.pathname === "/oauth/token") {
        expect(request.headers.authorization).toContain(
          Buffer.from(`${canaries.clientId}:${canaries.clientSecret}`).toString(
            "base64",
          ),
        );
        expect(Buffer.concat(chunks).toString("utf8")).toContain(canaries.code);
        response.end(
          JSON.stringify({ access_token: canaries.token, scope: "mcp:read" }),
        );
        return;
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (payload.method === "initialize") {
        response.setHeader("Mcp-Session-Id", "oauth-session");
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "connectwise-mcp-v2", version: "test" },
            },
          }),
        );
      } else if (payload.method === "tools/list") {
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: { tools: toolCatalog },
          }),
        );
      } else if (payload.method === "tools/call") {
        let data;
        if (payload.params.name === "whoami") {
          data = { profileAlias: "TEST_PROFILE" };
        } else if (payload.params.name === "get_service_ticket") {
          data = { id: 1234, status: "New" };
        } else if (payload.params.name === "get_my_member") {
          data = {
            id: 149,
            firstName: canaries.business,
            status: { id: 1, name: "Active" },
          };
        } else if (
          payload.params.arguments.route === "service.boards.statuses"
        ) {
          data = [{ id: 1, name: canaries.business }];
        } else {
          data = [
            {
              id: 2,
              member: { id: 149, name: canaries.business },
              start: "2026-09-01T09:00:00Z",
              end: "2026-09-01T10:00:00Z",
              name: canaries.business,
            },
          ];
        }
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: payload.id,
            result: { content: [{ type: "text", text: JSON.stringify(data) }] },
          }),
        );
      } else {
        response.end(JSON.stringify({ jsonrpc: "2.0", result: {} }));
      }
    });
    await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${mock.address().port}`;

    const fakeBin = await mkdtemp(join(tmpdir(), "cw-smoke-open-"));
    const fakeOpen = join(fakeBin, "open");
    await writeFile(
      fakeOpen,
      `#!/usr/bin/env node
const url = new URL(process.argv[2]);
const state = url.searchParams.get("state");
await fetch(url.origin + "/capture?state=" + encodeURIComponent(state));
const callback = new URL(url.searchParams.get("redirect_uri"));
callback.searchParams.set("code", ${JSON.stringify(canaries.code)});
callback.searchParams.set("state", state);
await fetch(callback);
`,
    );
    await chmod(fakeOpen, 0o700);

    const child = spawn(process.execPath, [smokePath.pathname], {
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        SMOKE_BASE_URL: baseUrl,
        SMOKE_EXPECT_RESOURCE: `${baseUrl}/mcp`,
        NODE_ENV: "test",
        SMOKE_ALLOW_INSECURE_LOCALHOST: "1",
        SMOKE_ACCESS_TOKEN: "",
        SMOKE_LOGIN_TIMEOUT_MS: "5000",
        SMOKE_EXPECT_PROFILE_ALIAS: "TEST_PROFILE",
        SMOKE_TICKET_ID: "1234",
        SMOKE_EXPECT_MEMBER_ID: "149",
        SMOKE_BOARD_ID: "32",
        SMOKE_SCHEDULE_START_DATE: "2026-09-01",
        SMOKE_SCHEDULE_END_DATE: "2026-09-07",
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const exitCode = await new Promise((resolve) =>
      child.once("close", resolve),
    );
    await new Promise((resolve) => mock.close(resolve));
    await rm(fakeBin, { recursive: true, force: true });

    expect(exitCode).toBe(0);
    expect(capturedState).not.toBe("");
    expect(output).toContain(
      "PASS: interactive OAuth and read-only staging subset passed.",
    );
    expect(output).toContain(
      "Manual staging acceptance checklist remains required.",
    );
    expect(output).not.toContain("OAuth login and token issuance not tested");
    expect(output).not.toContain("fully operational");
    expect(output).not.toContain("token ok (length");
    for (const value of [...Object.values(canaries), capturedState]) {
      expect(output).not.toContain(value);
    }
    expect(output).not.toContain(baseUrl);
  });

  it("prohibits pre-approval live write-tool probes", async () => {
    const checklist = await readFile(
      new URL("../docs/v2-staging-acceptance-checklist.md", import.meta.url),
      "utf8",
    );

    expect(checklist).toContain(
      "Do not invoke any write-capable tool against live staging",
    );
    expect(checklist).toContain("exact-release CI transport evidence");
    expect(checklist).not.toContain("call every write-capable tool");
  });

  it("does not contain response, authorization, or business-data log paths", async () => {
    const source = await readFile(
      new URL("../scripts/staging-live-smoke.mjs", import.meta.url),
      "utf8",
    );

    expect(source).not.toContain('log("detail:"');
    expect(source).not.toMatch(/log\([^\n]*authorizeUrl/);
    expect(source).not.toContain(".raw");
    expect(source).not.toMatch(
      /log\([^\n]*(?:member\.data|statusList|scheduleList)/,
    );
    expect(source).not.toContain("registration);");
    expect(source).not.toContain("payload.error");
    expect(source).not.toContain("statuses.text");
    expect(source).not.toContain("schedule.text");
    expect(source).not.toMatch(/statuses ok \(\$\{/);
    expect(source).not.toMatch(/entries ok \(\$\{/);
    expect(source).toContain("const scheduleList = schedule.data;");
    expect(source).not.toContain("schedule.data?.items");
    expect(source).toContain("readBoundedText(response)");
  });
});
