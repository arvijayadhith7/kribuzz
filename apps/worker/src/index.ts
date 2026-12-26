// Worker entrypoint: AI jobs, outbox publisher and the single simulator owner.
// The implementation lives in the API package so both processes share one engine; run with EMBED_WORKERS=false on the API.
import '@krikbuzz/api/src/worker-main.ts';
