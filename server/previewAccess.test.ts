import express from "express";
import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { installPreviewAccess } from "./_core/previewAccess";

const password = "test-fixture-ABCDEF0123456789-abcdefghijk";
const token = (username: string, value: string) =>
  "Basic " + Buffer.from(username + ":" + value).toString("base64");

async function withApp(
  env: NodeJS.ProcessEnv,
  run: (base: string, calls: () => number) => Promise<void>,
) {
  const app = express();
  let calls = 0;
  installPreviewAccess(app, env);
  app.use("/api/trpc", (_req, res) => {
    calls++;
    res.status(200).send("synthetic API response");
  });
  app.get("/", (_req, res) => { res.send("ADAM preview"); });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + (server.address() as AddressInfo).port, () => calls);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("Render preview access", () => {
  it("fails closed with an unset, short, or malformed setting", () => {
    for (const env of [
      { ADAM_PREVIEW_MODE: "1" },
      { ADAM_PREVIEW_MODE: "1", ADAM_PREVIEW_PASSWORD: "short" },
      { ADAM_PREVIEW_MODE: "1", ADAM_PREVIEW_PASSWORD: password + "\n" },
      { ADAM_PREVIEW_MODE: "free", ADAM_PREVIEW_PASSWORD: password },
    ]) expect(() => installPreviewAccess(express(), env)).toThrow();
  });

  it("blocks UI, chat, voice and wrong credentials; liveness does not hit API", async () => {
    await withApp({ ADAM_PREVIEW_MODE: "1", ADAM_PREVIEW_PASSWORD: password }, async (base, calls) => {
      for (const path of ["/", "/api/trpc/chat.live", "/api/trpc/chat.speak"]) {
        const denied = await fetch(base + path, { method: path.endsWith("speak") ? "POST" : "GET" });
        expect(denied.status).toBe(401);
        expect(denied.headers.get("cache-control")).toBe("no-store");
      }
      const wrong = await fetch(base + "/api/trpc/chat.live", {
        headers: { Authorization: token("other-user", password) },
      });
      expect(wrong.status).toBe(401);
      const health = await fetch(base + "/healthz");
      expect(health.status).toBe(200);
      expect(await health.text()).toBe("ok");
      expect((await fetch(base + "/healthz", { method: "POST" })).status).toBe(401);
      expect(calls()).toBe(0);
    });
  });

  it("allows correct credentials without bypassing the application", async () => {
    await withApp({ ADAM_PREVIEW_MODE: "1", ADAM_PREVIEW_PASSWORD: password }, async (base, calls) => {
      const ok = await fetch(base + "/api/trpc/chat.live", {
        headers: { Authorization: token("adam-preview", password) },
      });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(calls()).toBe(1);
    });
  });

  it("does not add the preview guard to an ordinary deployment", async () => {
    await withApp({}, async (base, calls) => {
      expect((await fetch(base + "/api/trpc/chat.live")).status).toBe(200);
      expect(calls()).toBe(1);
    });
  });
});
