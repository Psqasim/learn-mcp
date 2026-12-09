import type { Client } from "pg";
import { toVectorLiteral, type Passage } from "../lib/embedding.mjs";

// Writing a company's policy documents. The only writer in the Worker: an
// admin's add_policy_document tool. Embeddings for the passages are made by
// the caller (src/embed.ts) BEFORE the database is opened.

// Limits that keep one call small and one company's tables from growing
// without bound. A rule is at most 1,000 characters (lib/embedding.mjs).
export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_PASSAGES_PER_DOCUMENT = 50;
export const MAX_DOCUMENTS_PER_COMPANY = 50;

export class PolicyRejected extends Error {}

const EXISTS_SQL = "SELECT 1 FROM sales.policy_documents WHERE org_id = $1 AND document_id = $2";

export async function policyExists(db: Client, orgId: string, documentId: string): Promise<boolean> {
  return ((await db.query(EXISTS_SQL, [orgId, documentId])).rowCount ?? 0) > 0;
}

// Replaces one document in a single transaction (forTenant opens it): the
// document row is created or updated, its old passages are deleted and the
// new ones inserted. If anything fails, everything rolls back, so a document
// is never left half old and half new. Every statement names the company, and
// row-level security checks it again.
export async function replacePolicyDocument(
  db: Client,
  orgId: string,
  userId: string,
  doc: { documentId: string; title: string; passages: Passage[]; vectors: number[][] },
): Promise<{ replaced: boolean }> {
  // One writer per company at a time. Without this, two admins adding a new
  // document together could both count 49 documents and both insert, ending
  // at 51. The lock is held until the transaction ends, and is per company, so
  // other companies are never held up.
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`policy-documents:${orgId}`]);

  const replaced = await policyExists(db, orgId, doc.documentId);

  if (!replaced) {
    const { rows } = await db.query<{ n: string }>("SELECT count(*) AS n FROM sales.policy_documents WHERE org_id = $1", [orgId]);
    if (Number(rows[0]!.n) >= MAX_DOCUMENTS_PER_COMPANY) {
      throw new PolicyRejected(
        `Your company already has ${MAX_DOCUMENTS_PER_COMPANY} policy documents, the most allowed. ` +
          "Replace one of the existing documents (use its id) instead of adding another.",
      );
    }
  }

  await db.query(
    `INSERT INTO sales.policy_documents (org_id, document_id, title, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, document_id)
     DO UPDATE SET title = EXCLUDED.title, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [orgId, doc.documentId, doc.title, userId],
  );
  await db.query("DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, doc.documentId]);
  for (const [index, passage] of doc.passages.entries()) {
    await db.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, doc.documentId, passage.line, passage.content, toVectorLiteral(doc.vectors[index]!)],
    );
  }
  return { replaced };
}
