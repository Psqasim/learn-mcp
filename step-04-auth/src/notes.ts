// Notes storage on Workers KV. The tools in server.ts call these helpers and
// never touch KV directly, so the storage details live in one place.
//
// Every helper takes `scope`, the caller's tenant prefix from tenantPrefix()
// in identity.ts (org:<orgId>:user:<userId>:). Keys look like
// org:<orgId>:user:<userId>:note:<noteId>, and listing reads only the caller's
// prefix, so one user can never see, read or delete another user's notes.

export interface Note {
  id: string;
  account: string;
  text: string;
  createdAt: string;
}

// Small summary kept as KV metadata on each key, so list_notes can show and
// filter notes without reading every full note (KV metadata is capped at 1 KB).
export interface NoteSummary {
  id: string;
  account: string;
  createdAt: string;
  preview: string;
}

const PREVIEW_LENGTH = 120;

const notesPrefix = (scope: string) => `${scope}note:`;
const keyFor = (scope: string, id: string) => `${notesPrefix(scope)}${id}`;

function toSummary(note: Note): NoteSummary {
  const preview =
    note.text.length > PREVIEW_LENGTH ? `${note.text.slice(0, PREVIEW_LENGTH)}…` : note.text;
  return { id: note.id, account: note.account, createdAt: note.createdAt, preview };
}

export async function createNote(kv: KVNamespace, scope: string, account: string, text: string): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    account,
    text,
    createdAt: new Date().toISOString(),
  };
  await kv.put(keyFor(scope, note.id), JSON.stringify(note), { metadata: toSummary(note) });
  return note;
}

// Another user's note id simply isn't under this scope, so it reads as "not
// found": the caller can't even tell that the note exists.
export async function getNote(kv: KVNamespace, scope: string, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(scope, id), "json");
}

export async function deleteNote(kv: KVNamespace, scope: string, id: string): Promise<Note | null> {
  const note = await getNote(kv, scope, id);
  if (note) await kv.delete(keyFor(scope, id));
  return note;
}

// Returns every note summary in the caller's scope, newest first, optionally
// only for one account. KV lists at most 1,000 keys per call, so we follow the
// cursor to the end.
export async function listNotes(kv: KVNamespace, scope: string, account?: string): Promise<NoteSummary[]> {
  const wanted = account?.toLowerCase();
  const summaries: NoteSummary[] = [];
  let cursor: string | undefined;

  do {
    const page = await kv.list<NoteSummary>({ prefix: notesPrefix(scope), cursor });
    for (const key of page.keys) {
      if (!key.metadata) continue;
      if (wanted && key.metadata.account.toLowerCase() !== wanted) continue;
      summaries.push(key.metadata);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
