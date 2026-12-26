import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPageContent } from "./crawlHandler";

describe("fetchPageContent", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports HTTP status for non-ok responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404, statusText: "Not Found" })));
    await expect(fetchPageContent("https://example.test/novita")).resolves.toEqual({
      content: null,
      error: "HTTP 404 Not Found",
    });
  });

  it("reports timeout distinctly", async () => {
    const err = new Error("timed out"); err.name = "TimeoutError";
    vi.stubGlobal("fetch", vi.fn(async () => { throw err; }));
    await expect(fetchPageContent("https://example.test")).resolves.toEqual({
      content: null,
      error: "Timeout after 15000ms",
    });
  });
});
