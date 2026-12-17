# Search/indexing validation

## Behavior

- Markdown chunking is algorithm version 3. Short, contiguous sibling sections are grouped only below a shared non-root heading; groups target 300–500 estimated tokens and stay within 1,800 characters. Original line endings and source offsets are retained. `source.indexChunks` remains verbatim and keeps its existing IDs.
- The chunk version is part of automatic-note content hashes. Search/open does not migrate an index. Existing v1 remains read-only; existing v2 keeps working. An explicit Sync/Rebuild applies the new chunking and reuses matching vectors; newly combined chunks may need embeddings and may incur provider charges. Full Regenerate is still separate.
- Fusion weights vector ranks more than FTS ranks; exact identifiers receive a separate exact-match boost. Similar chunks from different notes/sources in the same scope collapse into one result, with other IDs/titles/heading paths in `alternatives`. High lexical overlap or dense-vector cosine >= 0.965 is required; condition/permission markers must match, so negated or opposite-policy passages stay separate.
- Short (<300-token) v2 chunks may include parent-heading passages from the same note and scope. Neighbors and parents share a 12,000-character response-wide context budget and retain their original note/source IDs.

## Optional local Qwen3-Reranker

Kvasir does not start a server, install a runtime, or download weights. To opt in, first provide a locally running vLLM-compatible Qwen3-Reranker endpoint using weights already present on the machine, then set:

```text
NOTES_RERANK_URL=http://127.0.0.1:8000/v1/rerank
NOTES_RERANK_MODEL=Qwen/Qwen3-Reranker-0.6B
NOTES_RERANK_TIMEOUT_MS=700
```

The API uses the vLLM `/v1/rerank` request (`model`, `query`, `documents`, `top_n`, `return_documents:false`). The app only accepts literal loopback HTTP URLs, rejects redirects, sends at most 20 candidates (each at most 1,200 characters; query 1,000 characters), redacts recognized secrets, caps the response at 64 KiB, and caps timeout at 2 seconds. It sends no candidate text to OpenRouter or another remote host. With no configuration, fusion ranking is used; on local failure it falls back to fusion and exposes `rerankerError`.

## Fake benchmark

Run only against the synthetic fixtures and a temporary index:

```powershell
$env:NOTES_EMBED_FAKE='1'
$env:NOTES_SIDECAR_DIR=(Resolve-Path .).Path
bun run benchmark-search.ts
```

The fixed 30-query set was measured before and after the search changes, with reranking disabled:

| Metric | Before | After |
| --- | ---: | ---: |
| Hit@5 | 0.900 | 0.867 |
| MRR@10 | 0.806 | 0.787 |
| nDCG@10 | 0.852 | 0.837 |
| p95 search time | 153 ms | ≈220 ms |

The post-change fake run is worse on this bag-of-words embedding fixture and slower (extra local candidate-vector reads for semantic dedupe). These figures were recorded, not tuned against. Fake vectors are not a proxy for Qwen semantic quality; confirm the ranking change on the real index before adopting it.

Ablation on the same temporary fixture isolated the quality change: restoring equal vector/FTS RRF weights returned Hit@5/MRR/nDCG to `0.900/0.806/0.852`; changing only the candidate limit from 35 back to 30 kept the lower `0.867/0.787/0.837`; disabling the exact-identifier boost also kept those lower scores. Thus the regression comes from the increased vector-vs-FTS weights, not candidate loss, deduplication, or the identifier boost. Deduplication has no eligible same-scope duplicates in this fixture. Literal identifier queries (`daily-report Grafana`, `nodes offline`, `bandwidth-stats/nodes`, `shop-exporter`, `docker-compose.yaml`) stayed rank 1 in both current and baseline-like runs; the boost did not measurably change them. All ablation edits were reverted; production weights remain unchanged.

## Read-only Limbus check

The supplied real baseline is the comparison reference. After the updated Sidecar is loaded, run the existing read-only `kvasir_semantic_search` tool for each query with `scope:"project"`, the absolute Limbus project directory, and `k:6`; record only ranked note/source IDs and titles. Do not call Sync/Rebuild/Regenerate or inspect credentials. Run `kvasir_index_status` before/after to confirm the index did not change. Repeat with local reranking disabled and enabled only if the local model server is already configured.

1. `Как напомнить клиенту, что скоро закончится оплаченный период доступа?` — baseline had two duplicate passages about a non-paying client; the automatic-notification section was absent.
2. `Где смотреть выручку, количество активных подписчиков и расход трафика по серверам?` — baseline `daily-report` was rank 3.
3. `Как устроен проект, из каких основных частей он состоит и как они взаимодействуют?` — baseline project structure was vector rank 1 but fusion rank 6; license passages occupied ranks 1–2.
4. `Какой сервис передаёт показатели магазина в Prometheus?` — baseline `shop-exporter` was rank 1.
5. `Как ограничена видимость данных клиентов у партнерских ботов?` — baseline correct result was rank 1 and a copy rank 2.

This session did not run that post-change check: Rune install/restart and real-index writes were explicitly out of scope, and the running plugin cannot load these source changes until deployment. The user-provided real baseline remains the only real-index measurement here. The supplied chunk profile (961 automatic chunks, 555 under 100 tokens; median 87; 905 with headings; 826 manual) was not reread or reindexed. To measure the new chunk counts, first take an approved read-only sample/profile, then explicitly Sync/Rebuild; this can embed newly grouped text and may incur provider charges.
