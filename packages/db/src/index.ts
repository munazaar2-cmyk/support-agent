export { checkConnection, resetPool, withTenant } from './pool.ts';
export { assertTestDatabase } from './guard.ts';
export {
  createDraftPolicy,
  activatePolicy,
  loadActivePolicy,
  type PolicyInput,
  type PolicyWithRules,
} from './policies.ts';
export {
  createSupportToolRegistry,
  type SupportToolOptions,
} from './tools.ts';
export {
  hashDocument,
  ingestDocument,
  searchDocuments,
  documentSearchDefaults,
  type DocumentSource,
  type IngestDocumentInput,
  type IngestDocumentResult,
  type SearchDocumentResult,
} from './documents.ts';
export {
  ingestLocalDirectory,
  ingestPublicUrls,
  type IngestionSummary,
} from './ingestion.ts';
export {
  EMBEDDING_DIMENSIONS,
  EmbeddingSchema,
  FakeEmbedder,
  GeminiEmbedder,
  type Embedder,
  type Embedding,
} from './embeddings.ts';
