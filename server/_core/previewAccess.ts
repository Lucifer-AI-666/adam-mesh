import { createHash, timingSafeEqual } from "node:crypto";
import type { Express } from "express";

function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest();
}

// Only for a limited, independent staging instance. Normal ADAM is unchanged.
export function installPreviewAccess(app: Express, env: NodeJS.ProcessEnv = process.env) {
  const mode = env.ADAM_PREVIEW_MODE;
  if (mode === undefined || mode === "0") return;
  if (mode !== "1") throw new Error("ADAM_PREVIEW_MODE must be 0 or 1");

  const password = env.ADAM_PREVIEW_PASSWORD;
  if (!password || !/^[\x21-\x7e]{32,128}$/.test(password)) {
    throw new Error("Preview requires a 32–128 character ADAM_PREVIEW_PASSWORD");
  }

  const expected = digest(
    "Basic " + Buffer.from("adam-preview:" + password, "utf8").toString("base64"),
  );

  app.use((_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
    next();
  });

  // Liveness only. No configuration, database calls or model calls.
  app.get("/healthz", (_req, res) => {
    res.type("text/plain").send("ok");
  });

  app.use((req, res, next) => {
    const value = req.get("authorization") ?? "";
    const normalized = value.replace(/^Basic /i, "Basic ");
    if (timingSafeEqual(expected, digest(normalized))) {
      next();
      return;
    }
    res.set("WWW-Authenticate", 'Basic realm="ADAM preview", charset="UTF-8"');
    res.status(401).type("text/plain").send("Preview authentication required.");
  });
}
