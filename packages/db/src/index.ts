export { checkConnection, resetPool, resolveTicketTenant, withTenant } from './pool.ts';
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
  loadAgentTicket,
  createAgentRun,
  recordAgentToolCall,
  completeAgentRun,
  type AgentTicket,
  type StoredAgentRun,
  type AgentToolCallRecord,
  type AgentRunCompletion,
  AgentOutputDiagnosticsSchema,
  type AgentOutputDiagnostics,
} from './agent-run-store.ts';
export {
  EMBEDDING_DIMENSIONS,
  EmbeddingSchema,
  FakeEmbedder,
  GeminiEmbedder,
  type Embedder,
  type Embedding,
} from './embeddings.ts';
export { loadDbCliEnv } from './cli-env.ts';
export { seedDevelopmentTenant } from './seed-tenant.ts';
