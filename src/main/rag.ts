import { createHash, randomUUID } from "crypto";
import {
  ragCloseWorkspace,
  ragDeleteEmbeddings,
  ragDeleteWorkspace,
  ragListWorkspaces,
  ragSaveEmbeddings,
  ragSearch,
  type RagEmbeddedDoc,
} from "@qvac/sdk";
import * as secureStore from "./secure-store";
import { embedTexts, ensureEmbeddingModel } from "./embeddings";

export const TOP_K = 6;
export const MAX_HIT_CHARS = 600;
const MIN_SCORE = 0.2;
const CANDIDATE_FACTOR = 3;

const EMBED_MODEL_TAG = "embeddinggemma-300m-q4";

const workspaceFor = (projectId: number): string => `project-${projectId}`;
const OPAQUE_PREFIX = "ref:";

interface PendingDoc {
  id: string;
  content: string;
}

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");
const money = (value: number): string => value.toFixed(2);

const collectRecords = (projectId: number): PendingDoc[] => {
  const docs: PendingDoc[] = [];

  const transactions = secureStore.query<{
    id: number;
    date: string;
    type: string;
    amount: number;
    description: string | null;
    category: string | null;
    account: string | null;
    currency: string;
  }>(
    `SELECT t.id, t.date, t.type, t.amount, t.description,
            c.name AS category, a.name AS account, COALESCE(a.currency, p.currency) AS currency
     FROM transactions t
     LEFT JOIN categories c ON c.id = t.category_id
     LEFT JOIN accounts a ON a.id = t.account_id
     JOIN projects p ON p.id = t.project_id
     WHERE t.project_id = ?`,
    [projectId],
  );
  for (const t of transactions) {
    const parts = [
      `${t.date}: ${t.type} of ${money(t.amount)} ${t.currency}`,
      t.category ? `category ${t.category}` : null,
      t.account ? `account ${t.account}` : null,
      t.description ? `— ${t.description}` : null,
    ].filter(Boolean);
    docs.push({ id: `transaction-${t.id}`, content: parts.join(" ") });
  }

  const goals = secureStore.query<{
    id: number;
    name: string;
    target_amount: number;
    current_amount: number;
    deadline: string | null;
  }>(
    `SELECT g.id, g.name, g.target_amount, g.current_amount, g.deadline
     FROM goals g
     WHERE g.project_id = ?`,
    [projectId],
  );
  for (const g of goals) {
    const deadline = g.deadline ? `, deadline ${g.deadline}` : "";
    docs.push({
      id: `goal-${g.id}`,
      content: `Goal "${g.name}": saved ${money(g.current_amount)} of ${money(g.target_amount)}${deadline}`,
    });
  }

  const receipts = secureStore.query<{
    id: number;
    parsed_data: string | null;
  }>(
    `SELECT rc.id, rc.parsed_data
     FROM receipts rc
     JOIN transactions t ON t.id = rc.transaction_id
     WHERE t.project_id = ? AND rc.parsed_data IS NOT NULL`,
    [projectId],
  );
  for (const rc of receipts) {
    const content = receiptToText(rc.parsed_data);
    if (content) docs.push({ id: `receipt-${rc.id}`, content });
  }

  return docs;
};

const receiptToText = (parsed: string | null): string | null => {
  if (!parsed) return null;
  try {
    const data = JSON.parse(parsed) as {
      merchant?: string;
      date?: string;
      total?: number | string;
      items?: { name?: string }[];
    };
    const parts = [
      data.merchant ? `Receipt from ${data.merchant}` : "Receipt",
      data.date ? `dated ${data.date}` : null,
      data.total != null ? `total ${data.total}` : null,
      data.items?.length
        ? `items: ${data.items
            .map((i) => i.name)
            .filter(Boolean)
            .join(", ")}`
        : null,
    ].filter(Boolean);
    return parts.join(", ");
  } catch {
    return null;
  }
};

/** Records whose current text is not yet in the vector store (persisted across restarts). */
const pendingOnly = (projectId: number, docs: PendingDoc[]): PendingDoc[] => {
  const known = new Map(
    secureStore
      .query<{
        doc_id: string;
        content_hash: string;
      }>("SELECT doc_id, content_hash FROM rag_texts WHERE project_id = ?", [
        projectId,
      ])
      .map((r) => [r.doc_id, r.content_hash]),
  );
  return docs.filter((d) => known.get(d.id) !== sha256(d.content));
};

const saveDocs = async (
  projectId: number,
  docs: PendingDoc[],
): Promise<void> => {
  if (docs.length === 0) return;
  const workspace = workspaceFor(projectId);

  const fresh = docs.filter(
    (d) =>
      !secureStore.query(
        "SELECT 1 FROM rag_texts WHERE project_id = ? AND doc_id = ?",
        [projectId, d.id],
      )[0],
  );
  if (fresh.length > 0) {
    try {
      await ragDeleteEmbeddings({ workspace, ids: fresh.map((d) => d.id) });
    } catch {
      console.error("[rag] could not purge legacy entries before re-indexing");
    }
  }

  const vectors = await embedTexts(docs.map((d) => d.content));
  const embedded: RagEmbeddedDoc[] = docs.map((d, i) => ({
    id: d.id,
    content: `${OPAQUE_PREFIX}${randomUUID()}`,
    embedding: vectors[i],
    embeddingModelId: EMBED_MODEL_TAG,
  }));
  await ragSaveEmbeddings({ workspace, documents: embedded });

  secureStore.transaction(() => {
    for (const d of docs) {
      secureStore.exec(
        `INSERT INTO rag_texts (project_id, doc_id, content, content_hash) VALUES (?, ?, ?, ?)
         ON CONFLICT(project_id, doc_id) DO UPDATE SET content = excluded.content,
                                                       content_hash = excluded.content_hash`,
        [projectId, d.id, d.content, sha256(d.content)],
      );
    }
  });
};

export const indexProject = async (projectId: number): Promise<void> => {
  const pending = pendingOnly(projectId, collectRecords(projectId));
  if (pending.length === 0) return;
  console.log(`[rag] embedding ${pending.length} new record(s)`);
  await saveDocs(projectId, pending);
};

export const textScore = (query: string, content: string): number => {
  const queryTerms = query.toLowerCase().split(/\s+/);
  const contentLower = content.toLowerCase();
  const exactMatches = queryTerms.filter((term) =>
    contentLower.includes(term),
  ).length;
  const contentTerms = contentLower.split(/\s+/);
  const positions = new Map<string, number>();
  for (const term of queryTerms) {
    const pos = contentTerms.indexOf(term);
    if (pos !== -1) positions.set(term, pos);
  }
  let proximity = 0;
  if (positions.size > 1) {
    const pos = [...positions.values()];
    proximity = 1 / (1 + (Math.max(...pos) - Math.min(...pos)) / 10);
  }
  return (exactMatches / queryTerms.length) * 0.7 + proximity * 0.3;
};

export const retrieve = async (
  projectId: number,
  queryText: string,
): Promise<string[]> => {
  const modelId = await ensureEmbeddingModel();
  const results = await ragSearch({
    modelId,
    query: queryText,
    topK: TOP_K * CANDIDATE_FACTOR,
    workspace: workspaceFor(projectId),
  });

  const texts = new Map(
    results.length === 0
      ? []
      : secureStore
          .query<{ doc_id: string; content: string }>(
            `SELECT doc_id, content FROM rag_texts
             WHERE project_id = ? AND doc_id IN (${results.map(() => "?").join(",")})`,
            [projectId, ...results.map((r) => r.id)],
          )
          .map((r) => [r.doc_id, r.content]),
  );

  const scored = results
    .map((r) => {
      // Legacy entries (indexed before this change) still carry their text in
      // the store; their score already includes the text component.
      const legacy = !r.content.startsWith(OPAQUE_PREFIX);
      const text = texts.get(r.id) ?? (legacy ? r.content : null);
      if (text === null) return null;
      const score = legacy
        ? r.score
        : r.score + 0.3 * textScore(queryText, text);
      return { text, score };
    })
    .filter(
      (r): r is { text: string; score: number } =>
        r !== null && r.score >= MIN_SCORE,
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_K);

  console.log(`[rag] retrieved ${scored.length}/${results.length} chunk(s)`);
  return scored.map((r) =>
    r.text.length > MAX_HIT_CHARS
      ? `${r.text.slice(0, MAX_HIT_CHARS)}…`
      : r.text,
  );
};

export const buildRagContext = async (
  projectId: number,
  queryText: string,
): Promise<string[]> => {
  if (!queryText.trim()) return [];
  try {
    await indexProject(projectId);
    return await retrieve(projectId, queryText);
  } catch (err) {
    console.error(
      `[rag] retrieval failed, continuing without it (${(err as Error)?.name ?? "error"})`,
    );
    return [];
  }
};

// Persist already-chunked document text. Used by the document upload flow.
export const indexDocumentChunks = async (
  projectId: number,
  documentId: number,
  chunks: string[],
): Promise<void> => {
  const docs = chunks.map((content, i) => ({
    id: `doc-${documentId}-${i}`,
    content,
  }));
  await saveDocs(projectId, docs);
};

// Remove a document's chunks from the vector workspace and the encrypted text table.
export const deleteDocumentChunks = async (
  projectId: number,
  documentId: number,
  chunkCount: number,
): Promise<void> => {
  if (chunkCount <= 0) return;
  const ids = Array.from(
    { length: chunkCount },
    (_, i) => `doc-${documentId}-${i}`,
  );
  try {
    await ragDeleteEmbeddings({ workspace: workspaceFor(projectId), ids });
  } catch {
    console.error(
      "[rag] failed to delete document chunks from the vector store",
    );
  }
  secureStore.exec(
    `DELETE FROM rag_texts WHERE project_id = ? AND doc_id IN (${ids.map(() => "?").join(",")})`,
    [projectId, ...ids],
  );
};

/**
 * Delete every project workspace. Called on app reset: the vector store lives
 * outside the encrypted DB, and project ids restart at 1 after a reset, so a
 * leftover `project-1` would otherwise feed old records into the new database.
 */
export const purgeAllWorkspaces = async (): Promise<{
  deleted: number;
  failed: number;
}> => {
  let deleted = 0;
  let failed = 0;
  for (const ws of await ragListWorkspaces()) {
    if (!/^project-\d+$/.test(ws.name)) continue;
    try {
      if (ws.open)
        await ragCloseWorkspace({ workspace: ws.name, deleteOnClose: true });
      else await ragDeleteWorkspace({ workspace: ws.name });
      deleted++;
    } catch {
      failed++;
    }
  }
  if (failed)
    console.error(`[rag] ${failed} workspace(s) could not be deleted`);
  return { deleted, failed };
};
