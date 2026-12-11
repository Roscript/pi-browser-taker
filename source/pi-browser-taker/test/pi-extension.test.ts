import { strict as assert } from "node:assert";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import browserPicker from "../pi-bap/index.ts";

function fakeSession(id: string) {
  const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
  const tools = new Map<string, { execute: () => Promise<{ content: Array<{ text: string }> }> }>();
  const api = {
    on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => handlers.set(event, handler),
    registerTool: (tool: { name: string; execute: () => Promise<{ content: Array<{ text: string }> }> }) => tools.set(tool.name, tool),
    getSessionName: () => id,
  } as unknown as ExtensionAPI;
  const ctx = {
    hasUI: false,
    isIdle: () => true,
    sessionManager: { getSessionId: () => id, getEntries: () => [] },
  } as unknown as ExtensionContext;
  browserPicker(api);
  return {
    start: () => handlers.get("session_start")!({}, ctx),
    stop: () => handlers.get("session_shutdown")!({ reason: "quit" }, ctx),
    async info() { return JSON.parse((await tools.get("browser_picker_status")!.execute()).content[0].text); },
  };
}

test("SDK sessions keep separate BAP identities and shutdown lifetimes in one Pi process", async () => {
  const root = mkdtempSync(join(tmpdir(), "bap-sdk-"));
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => server.close(() => resolve()));
  const previous = { BAP_STATE_DIR: process.env.BAP_STATE_DIR, BAP_SCREENSHOT_DIR: process.env.BAP_SCREENSHOT_DIR, BAP_DISCOVERY_PORT: process.env.BAP_DISCOVERY_PORT };
  process.env.BAP_STATE_DIR = root;
  process.env.BAP_SCREENSHOT_DIR = join(root, "shots");
  process.env.BAP_DISCOVERY_PORT = String(address.port);
  const main = fakeSession("ses_main");
  const helper = fakeSession("ses_helper");
  try {
    await main.start();
    const mainInfo = await main.info();
    await helper.start();
    assert.equal((await main.info()).sessionId, "ses_main");
    const helperInfo = await helper.info();
    assert.equal(helperInfo.sessionId, "ses_helper");
    assert.notEqual(mainInfo.id, helperInfo.id);
    assert.equal(readdirSync(join(root, "instances")).length, 2);
    await helper.stop();
    assert.equal((await main.info()).sessionId, "ses_main");
    assert.equal((await fetch(`http://127.0.0.1:${mainInfo.port}/health`)).status, 200);
  } finally {
    await helper.stop();
    await main.stop();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
