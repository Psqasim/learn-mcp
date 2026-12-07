// Embedding code shared by the Worker (src/embed.ts), the owner's scripts
// (scripts/embed.mjs) and the test setup. Plain JavaScript with no imports,
// so Node can run it directly and Wrangler can bundle it. Types are in
// embedding.d.mts.
//
// Nothing here prints a vector, a token or a connection string.

// The one model for everything: passages and questions MUST be embedded by
// the same model, or their vectors live on different "maps" and the nearest
// ones are nonsense, with no error to warn you.
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

// How many numbers the model returns for each text. The database columns are
// vector(1024); a vector of any other length would fail on insert.
export const EMBEDDING_DIMENSIONS = 1024;

// Workers AI accepts at most 100 texts in one call.
export const MAX_BATCH = 100;

// Accepts what a Workers AI call returns, either as the Worker's AI binding
// gives it ({ data: number[][] }) or already unwrapped, and fails loudly
// unless there is one vector of exactly 1,024 finite numbers per input text.
// A wrong shape means a wrong model or a changed API: stop, don't guess.
export function checkVectors(output, expectedCount) {
  const vectors = Array.isArray(output) ? output : output?.data;
  if (!Array.isArray(vectors)) {
    throw new Error(`The embedding model returned an unexpected shape (no list of vectors) for ${EMBEDDING_MODEL}.`);
  }
  if (vectors.length !== expectedCount) {
    throw new Error(`Expected ${expectedCount} vector(s) from the embedding model, got ${vectors.length}.`);
  }
  vectors.forEach((vector, index) => {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Vector ${index} has ${Array.isArray(vector) ? vector.length : "no"} numbers, expected ${EMBEDDING_DIMENSIONS}. ` +
          "The model and the vector(1024) columns must match.",
      );
    }
    if (!vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error(`Vector ${index} contains a value that is not a finite number.`);
    }
  });
  return vectors;
}

// Calls Workers AI over its REST API, for the owner's scripts (the Worker uses
// its AI binding instead). The token comes from a git-ignored env file and is
// only ever sent in the Authorization header.
export async function embedViaRest(texts, { accountId, apiToken, fetchImpl = fetch }) {
  if (!accountId || !apiToken) {
    throw new Error("WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be set in the env file.");
  }
  const all = [];
  for (let start = 0; start < texts.length; start += MAX_BATCH) {
    const batch = texts.slice(start, start + MAX_BATCH);
    const response = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: batch }),
      },
    );
    // Never echo the response body into an error: it could repeat the request.
    if (!response.ok) throw new Error(`Workers AI answered HTTP ${response.status}.`);
    const body = await response.json();
    if (body?.success === false) throw new Error("Workers AI reported an error for the embedding request.");
    all.push(...checkVectors(body?.result ?? body, batch.length));
  }
  return all;
}

// ---------------------------------------------------------------------------
// The test embedder. Deterministic, offline, for unit tests and CI.
//
// It is NOT a meaning model. It hashes each word into one of 1,024 slots and
// normalizes the result, so two texts that share words get close vectors, and
// texts with no words in common are almost orthogonal. That is enough to test
// the plumbing (tables, row-level security, citations, the threshold logic)
// without a network. It cannot connect "PO" with "purchase order": quality
// numbers for the real model come only from the real model.

const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can do does for from has have how i if in is it its me my of on or " +
    "our so than that the their there they this to was we what when where which who will with you your"
  ).split(" "),
);

function stem(word) {
  return word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
}

function hash32(text) {
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function testEmbedOne(text) {
  const vector = new Array(EMBEDDING_DIMENSIONS).fill(0);
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w))
    .map(stem);
  for (const word of words) {
    const h = hash32(word);
    vector[h % EMBEDDING_DIMENSIONS] += (h >>> 16) & 1 ? 1 : -1;
  }
  const norm = Math.sqrt(vector.reduce((sum, n) => sum + n * n, 0));
  // No usable words at all: a fixed unit vector, never NaN from dividing by 0.
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((n) => n / norm);
}

export function testEmbed(texts) {
  return texts.map(testEmbedOne);
}

// ---------------------------------------------------------------------------
// Passages: one per numbered rule.

export const MAX_PASSAGE_LENGTH = 1000;

// Splits a policy document into one passage per numbered rule ("1. ...").
// `line` is the rule's line number in the document, so a citation points at
// the exact line a person can open. Headings and blank lines are skipped.
// Throws a message a person can act on, instead of storing a bad passage.
export function splitPolicy(text) {
  const passages = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, index) => {
    const match = /^\s*\d+[.)]\s+(\S.*)$/.exec(raw);
    if (!match) return;
    const content = match[1].trim();
    if (content.length > MAX_PASSAGE_LENGTH) {
      throw new Error(`The rule on line ${index + 1} is longer than ${MAX_PASSAGE_LENGTH} characters. Split it into shorter rules.`);
    }
    passages.push({ line: index + 1, content });
  });
  return passages;
}

// The document's title: its first "# heading", or null.
export function policyTitle(text) {
  const match = /^#\s+(\S.*)$/m.exec(text);
  return match ? match[1].trim() : null;
}

// pgvector reads a vector from text like "[0.1,0.2,...]". Passed as a
// parameter and cast with $n::vector, never pasted into the SQL.
export function toVectorLiteral(vector) {
  return `[${vector.join(",")}]`;
}
