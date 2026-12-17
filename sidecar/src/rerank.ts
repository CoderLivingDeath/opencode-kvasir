import { redactSecrets } from "./embed";

export async function rerankDocuments(query: string, documents: string[]): Promise<number[]> {
    const endpoint = String(process.env.NOTES_RERANK_URL || "").trim();
    const model = String(process.env.NOTES_RERANK_MODEL || "").trim();
    if (!endpoint && !model) return documents.map((_, index) => index);
    if (!endpoint || !model) throw new Error("Set both NOTES_RERANK_URL and NOTES_RERANK_MODEL to enable local reranking.");
    if (!documents.length || documents.length > 20) throw new Error("Local reranking accepts 1–20 candidates.");

    let url: URL;
    try { url = new URL(endpoint); } catch { throw new Error("NOTES_RERANK_URL must be a loopback HTTP URL."); }
    if (url.protocol !== "http:" || !["127.0.0.1", "::1", "[::1]"].includes(url.hostname.toLowerCase())
        || url.username || url.password || url.search || url.hash) {
        throw new Error("Local reranking only permits an unauthenticated loopback HTTP endpoint.");
    }

    const configuredTimeout = Number(process.env.NOTES_RERANK_TIMEOUT_MS) || 700;
    const timeout = Math.max(100, Math.min(2000, configuredTimeout));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetch(url, {
            method: "POST",
            redirect: "error",
            signal: controller.signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model,
                query: redactSecrets(String(query)).slice(0, 1000),
                documents: documents.map((text) => redactSecrets(String(text)).slice(0, 1200)),
                top_n: documents.length,
                return_documents: false,
            }),
        });
        if (!response.ok) throw new Error("Local reranker returned HTTP " + response.status + ".");
        const contentLength = Number(response.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > 65536) throw new Error("Local reranker response is too large.");
        const text = await response.text();
        if (text.length > 65536) throw new Error("Local reranker response is too large.");
        const body: any = JSON.parse(text);
        if (!Array.isArray(body?.results) || body.results.length !== documents.length) {
            throw new Error("Local reranker returned an incomplete result set.");
        }
        const seen = new Set<number>();
        const results = body.results.map((item: any) => {
            const index = Number(item?.index);
            const score = Number(item?.relevance_score);
            if (!Number.isInteger(index) || index < 0 || index >= documents.length || !Number.isFinite(score) || seen.has(index)) {
                throw new Error("Local reranker returned invalid scores.");
            }
            seen.add(index);
            return { index, score };
        });
        return results.sort((a: any, b: any) => b.score - a.score).map((item: any) => item.index);
    } finally {
        clearTimeout(timer);
    }
}
