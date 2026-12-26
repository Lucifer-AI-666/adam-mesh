import type { Request, Response } from "express";
import { sdk } from "./_core/sdk";
import { invokeLLM } from "./_core/llm";
import { addKnowledgeEntry, addCrawlLog } from "./db";
import { notifyOwner } from "./_core/notification";

// URLs to crawl from the Comune di Acqui Terme official site
const CRAWL_URLS = [
  "https://www.comune.acquiterme.al.it",
  "https://www.comune.acquiterme.al.it/servizi",
  "https://www.comune.acquiterme.al.it/amministrazione",
  "https://comune.acquiterme.al.it/Notizie",
  "https://www.comune.acquiterme.al.it/eventi",
];

export type FetchPageResult = { content: string | null; error: string | null };

export async function fetchPageContent(url: string): Promise<FetchPageResult> {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "ADAM-CivicBot/1.0 (Acqui Terme Civic Assistant)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      return { content: null, error: `HTTP ${response.status} ${response.statusText}`.trim() };
    }
    const html = await response.text();
    // Strip HTML tags for text content
    const text = html
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { content: text.slice(0, 10000), error: null }; // Limit content size
  } catch (err: any) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    return {
      content: null,
      error: isTimeout ? "Timeout after 15000ms" : (err?.message || String(err) || "Unknown fetch error"),
    };
  }
}

async function extractKnowledgeFromContent(content: string, url: string) {
  try {
    const response = await invokeLLM({
      messages: [
        {
          role: "system",
          content: `Sei un estrattore di informazioni per la knowledge base di ADAM, l'assistente civico di Acqui Terme.
Analizza il contenuto della pagina web e estrai le informazioni utili per i cittadini.
Restituisci un JSON array con le voci estratte. Ogni voce deve avere: title, content, category.
Le categorie possibili sono: Anagrafe, Tributi, Urbanistica, Servizi Sociali, Cultura, Turismo, Sport, Trasporti, Ambiente, Scuola, Salute, Commercio, Altro.
Estrai SOLO informazioni concrete e utili (orari, contatti, procedure, servizi). Ignora testo generico o di navigazione.
Se non ci sono informazioni utili, restituisci un array vuoto [].`
        },
        { role: "user", content: `URL: ${url}\n\nContenuto:\n${content.slice(0, 5000)}` }
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "knowledge_extraction",
          strict: true,
          schema: {
            type: "object",
            properties: {
              entries: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    content: { type: "string" },
                    category: { type: "string" },
                  },
                  required: ["title", "content", "category"],
                  additionalProperties: false,
                },
              },
            },
            required: ["entries"],
            additionalProperties: false,
          },
        },
      },
    });

    const parsed = JSON.parse(response.choices[0].message.content as string);
    return { entries: parsed.entries || [], extractionError: null as string | null };
  } catch (err: any) {
    // Do not swallow extraction failures: surface the reason in the crawl log
    // and in the owner notification instead of silently reporting 0 entries.
    return {
      entries: [],
      extractionError: err?.message || String(err) || "Unknown extraction error",
    };
  }
}

export async function crawlHandler(req: Request, res: Response) {
  try {
    // Authenticate the cron request
    const user = await sdk.authenticateRequest(req);
    if (!user.isCron || !user.taskUid) {
      return res.status(403).json({ error: "cron-only" });
    }

    let totalAdded = 0;
    let totalErrors = 0;
    const details: string[] = [];

    for (const url of CRAWL_URLS) {
      try {
        const { content, error: fetchError } = await fetchPageContent(url);
        if (!content) {
          const errorMessage = `Failed to fetch: ${fetchError || "Unknown fetch error"}`.slice(0, 1000);
          await addCrawlLog({ url, status: "error", errorMessage, scheduleCronTaskUid: user.taskUid });
          details.push(`${url}: ${errorMessage}`);
          totalErrors++;
          continue;
        }

        const { entries, extractionError } =
          await extractKnowledgeFromContent(content, url);
        if (extractionError) {
          await addCrawlLog({
            url,
            status: "error",
            errorMessage: `Extraction failed: ${extractionError}`.slice(0, 1000),
            scheduleCronTaskUid: user.taskUid,
          });
          details.push(`${url}: Extraction failed: ${extractionError}`);
          totalErrors++;
          continue;
        }
        let added = 0;
        let insertErrors = 0;
        let firstInsertError: string | null = null;

        for (const entry of entries) {
          try {
            await addKnowledgeEntry({
              title: entry.title,
              content: entry.content,
              category: entry.category,
              sourceUrl: url,
              verified: true,
            });
            added++;
          } catch (err: any) {
            insertErrors++;
            if (!firstInsertError) {
              firstInsertError = err?.message || String(err);
            }
          }
        }

        await addCrawlLog({
          url,
          status: insertErrors > 0 && added === 0 ? "error" : "success",
          entriesAdded: added,
          errorMessage:
            insertErrors > 0
              ? `Insert failed for ${insertErrors}/${entries.length} entries: ${firstInsertError}`.slice(0, 1000)
              : null,
          scheduleCronTaskUid: user.taskUid,
        });
        if (insertErrors > 0 && added === 0) totalErrors++;
        details.push(`${url}: ${added} voci aggiunte${insertErrors > 0 ? `, ${insertErrors} errori inserimento: ${firstInsertError}` : ""}`);
        totalAdded += added;
      } catch (err: any) {
        const errorMessage = err?.message || "Unknown error";
        await addCrawlLog({ url, status: "error", errorMessage, scheduleCronTaskUid: user.taskUid });
        details.push(`${url}: ${errorMessage}`);
        totalErrors++;
      }
    }

    // Heartbeat: notify owner on every run, including 0 entries / 0 errors,
    // so a silent run is distinguishable from a crawl that never ran.
    await notifyOwner({
      title: "🔄 ADAM Crawl Completato",
      content: `Crawling completato: ${totalAdded} voci aggiunte, ${totalErrors} errori su ${CRAWL_URLS.length} URL.\n${details.join("\n")}`,
    });

    res.json({
      ok: true,
      urlsCrawled: CRAWL_URLS.length,
      entriesAdded: totalAdded,
      errors: totalErrors,
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Crawl failed",
      stack: err?.stack,
      context: { url: req.url },
      timestamp: new Date().toISOString(),
    });
  }
}
