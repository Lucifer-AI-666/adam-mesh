import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { test } from "node:test";

// Resolve the application's existing TypeScript imports with no dependency install.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith("."))
        throw error;
      return nextResolve(specifier + ".ts", context);
    }
  },
});

// This suite always replaces fetch; no real key or provider account is used.
process.env.GEMINI_API_KEY = "test-key-not-real";
process.env.GROQ_API_KEY = "";
process.env.BUILT_IN_FORGE_API_KEY = "";
delete process.env.GEMINI_MODEL;

const { ENV } = await import("../server/_core/env.ts");
const { callGemini, streamAnswerText, streamGeminiText } = await import("../server/gemini.ts");
const { invokeLLM } = await import("../server/_core/llm.ts");
const opts = { systemPrompt: "Collaudo sintetico", messages: [{ role: "user", content: "Ciao." }] };
const candidate = text => ({ candidates: [{ content: { parts: [{ text }] } }] });
const event = text => "data: " + JSON.stringify(candidate(text));
async function collect(iterator) {
  const values = [];
  for await (const value of iterator) values.push(value);
  return values;
}
function fakeFetch(t, handler) {
  t.mock.method(globalThis, "fetch", handler);
}

test("uses the current default in both Gemini paths, without a key in the URL", async t => {
  const calls = [];
  fakeFetch(t, async (href, request) => {
    const url = new URL(href);
    calls.push(url.pathname);
    assert.equal(url.host, "generativelanguage.googleapis.com");
    assert.equal(url.searchParams.has("key"), false);
    assert.equal(new Headers(request.headers).get("x-goog-api-key"), "test-key-not-real");
    assert.ok(request.signal instanceof AbortSignal);
    if (url.pathname.endsWith(":streamGenerateContent")) {
      assert.equal(url.search, "?alt=sse");
      return new Response(event("Tutto bene.\n") + "\n");
    }
    assert.equal(JSON.parse(request.body).generationConfig.responseMimeType, "application/json");
    return Response.json(candidate("Risposta utile"));
  });
  assert.equal(await callGemini({ ...opts, jsonMode: true }), "Risposta utile");
  assert.deepEqual(await collect(streamAnswerText(opts)), ["Tutto bene.\n"]);
  assert.deepEqual(calls, [
    "/v1beta/models/gemini-3.6-flash:generateContent",
    "/v1beta/models/gemini-3.6-flash:streamGenerateContent",
  ]);
});

test("supports a configured model and handles SSE split across UTF-8 bytes and EOF", async t => {
  t.mock.method(console, "error", () => {});
  const old = ENV.geminiModel;
  ENV.geminiModel = "custom-model";
  try {
    fakeFetch(t, async href => {
      assert.equal(new URL(href).pathname, "/v1beta/models/custom-model:streamGenerateContent");
      const bytes = new TextEncoder().encode(event("Perché?") + "\r\n" + event(" Così."));
      const cut = bytes.indexOf(195) + 1;
      assert.ok(cut > 0);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, cut));
          controller.enqueue(bytes.slice(cut));
          controller.close();
        },
      }));
    });
    assert.deepEqual(await collect(streamGeminiText(opts)), ["Perché?", " Così."]);
  } finally {
    ENV.geminiModel = old;
  }
});

test("empty responses reject instead of looking like successful chat replies", async t => {
  fakeFetch(t, async href =>
    String(href).includes("streamGenerateContent")
      ? new Response(event("   ") + "\n\ndata: [DONE]\n")
      : Response.json(candidate("   "))
  );
  await assert.rejects(callGemini(opts), /returned no text/);
  await assert.rejects(collect(streamAnswerText(opts)), /empty stream/);
});

test("provider HTTP errors keep the status, not the response body", async t => {
  fakeFetch(t, async () => new Response("mock body not for logs", { status: 429 }));
  await assert.rejects(callGemini(opts), { message: "Gemini API error: 429" });
  await assert.rejects(collect(streamAnswerText(opts)), { message: "Gemini API error: 429" });
});

test("the Forge fallback reports its real configuration variable", async t => {
  fakeFetch(t, async () => assert.fail("no remote request expected"));
  await assert.rejects(invokeLLM({ messages: opts.messages }), /BUILT_IN_FORGE_API_KEY/);
});
