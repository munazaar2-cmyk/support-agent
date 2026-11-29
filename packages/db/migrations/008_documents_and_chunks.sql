CREATE TABLE app.documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  source text NOT NULL CHECK (source IN ('file', 'url')),
  url_or_path text NOT NULL CHECK (length(url_or_path) > 0),
  title text NOT NULL CHECK (length(title) > 0),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source, url_or_path)
);

CREATE TABLE app.chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  document_id uuid NOT NULL,
  heading_path text NOT NULL DEFAULT '',
  content text NOT NULL CHECK (length(content) > 0),
  token_count integer NOT NULL CHECK (token_count > 0),
  embedding vector(768) NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, document_id)
    REFERENCES app.documents(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, document_id, position)
);

CREATE INDEX documents_tenant_updated_idx
  ON app.documents (tenant_id, updated_at DESC);
CREATE INDEX chunks_embedding_hnsw_idx
  ON app.chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_tenant_document_position_idx
  ON app.chunks (tenant_id, document_id, position);

ALTER TABLE app.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.documents FORCE ROW LEVEL SECURITY;
CREATE POLICY documents_tenant_isolation ON app.documents
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE app.chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chunks FORCE ROW LEVEL SECURITY;
CREATE POLICY chunks_tenant_isolation ON app.chunks
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.documents, app.chunks TO app_user;
