// Loads one company's policy passages and product-description embeddings into
// a database. Shared by scripts/embed.mjs (npm run embed, the real model) and
// the test setup (the offline test embedder), so both fill the tables the same
// way. Runs as the OWNER: the connector stockroom_app may not write
// product embeddings, and the owner's BYPASSRLS lets one script write any
// company's rows. Every statement still names the company (org_id = $1).
//
// Replacing is safe to repeat: a document's passages are deleted and written
// again in one transaction, and product embeddings are simply overwritten.
import { readdir, readFile } from "node:fs/promises";
import { policyTitle, splitPolicy, toVectorLiteral } from "../lib/embedding.mjs";

const POLICIES_DIR = new URL("../policies/", import.meta.url);

export async function readPolicySet(policySet) {
  if (!/^[a-z]+$/.test(policySet)) throw new Error("A policy set is a folder name in policies/, letters only.");
  const dir = new URL(`${policySet}/`, POLICIES_DIR);
  const files = (await readdir(dir)).filter((name) => name.endsWith(".md")).sort();
  if (files.length === 0) throw new Error(`No .md policy documents in policies/${policySet}/.`);
  const documents = [];
  for (const file of files) {
    const text = await readFile(new URL(file, dir), "utf8");
    const passages = splitPolicy(text);
    if (passages.length === 0) throw new Error(`policies/${policySet}/${file} has no numbered rules.`);
    documents.push({ documentId: file.replace(/\.md$/, ""), title: policyTitle(text) ?? file, passages });
  }
  return documents;
}

// client: a connected pg Client (owner). embedTexts: (texts) => Promise<number[][]>.
export async function loadCompanyContent(client, { orgId, policySet, embedTexts }) {
  if (!orgId) throw new Error("A company id is required.");
  const documents = await readPolicySet(policySet);

  const products = (
    await client.query(
      "SELECT product_id, description FROM sales.products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
      [orgId],
    )
  ).rows;

  // Embed everything first (one network call per 100 texts), then write in a
  // single transaction, so a failed call never leaves half a company loaded.
  const passageTexts = documents.flatMap((doc) => doc.passages.map((p) => p.content));
  const vectors = await embedTexts([...passageTexts, ...products.map((p) => p.description)]);
  const passageVectors = vectors.slice(0, passageTexts.length);
  const productVectors = vectors.slice(passageTexts.length);

  await client.query("BEGIN");
  try {
    let next = 0;
    for (const doc of documents) {
      await client.query(
        `INSERT INTO sales.policy_documents (org_id, document_id, title, updated_by)
         VALUES ($1, $2, $3, 'seed')
         ON CONFLICT (org_id, document_id)
         DO UPDATE SET title = EXCLUDED.title, updated_at = now(), updated_by = 'seed'`,
        [orgId, doc.documentId, doc.title],
      );
      await client.query("DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, doc.documentId]);
      for (const passage of doc.passages) {
        await client.query(
          `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [orgId, doc.documentId, passage.line, passage.content, toVectorLiteral(passageVectors[next++])],
        );
      }
    }
    for (const [index, product] of products.entries()) {
      await client.query("UPDATE sales.products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [
        orgId,
        product.product_id,
        toVectorLiteral(productVectors[index]),
      ]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
  return { documents: documents.length, passages: passageTexts.length, products: products.length };
}
