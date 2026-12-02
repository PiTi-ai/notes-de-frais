import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type Section = 'hotel' | 'transport' | 'divers';
export type Categorie = '' | 'client' | 'collab' | 'autre';

export interface Expense {
  id: string;
  month: string; // YYYY-MM
  section: Section;
  date: string; // YYYY-MM-DD
  libelle: string; // Nom(s) invité(s) / commentaire / libellé
  categorie: Categorie;
  autrePrecision: string;
  typeEvenement: string;
  codeClient: string;
  fonction: string;
  societe: string;
  montant: number; // TTC
  tva: number;
  chantier: string;
  etablissement: string;
  provisoire: boolean;
  photoId?: string;
  createdAt: number;
  updatedAt?: number;
}

export interface Archive {
  month: string;
  generatedAt: number;
  total: number;
  tva: number;
  count: number;
  pdf: Blob;
}

export interface Settings {
  entete: string;
  agence: string;
  collaborateur: string;
  codeCollaborateur: string;
  apiKey: string;
  model: string;
}

export interface Usage {
  month: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

interface Schema extends DBSchema {
  expenses: { key: string; value: Expense; indexes: { month: string } };
  photos: { key: string; value: { id: string; blob: Blob } };
  archives: { key: string; value: Archive };
  kv: { key: string; value: unknown };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;
function db() {
  if (!dbp) {
    dbp = openDB<Schema>('note-de-frais', 1, {
      upgrade(d) {
        const s = d.createObjectStore('expenses', { keyPath: 'id' });
        s.createIndex('month', 'month');
        d.createObjectStore('photos', { keyPath: 'id' });
        d.createObjectStore('archives', { keyPath: 'month' });
        d.createObjectStore('kv');
      },
    });
  }
  return dbp;
}

export const DEFAULT_SETTINGS: Settings = {
  entete: '',
  agence: '',
  collaborateur: '',
  codeCollaborateur: '',
  apiKey: '',
  model: 'claude-opus-5-5',
};

export async function getSettings(): Promise<Settings> {
  const s = (await (await db()).get('kv', 'settings')) as Partial<Settings> | undefined;
  return { ...DEFAULT_SETTINGS, ...(s ?? {}) };
}
export async function saveSettings(s: Settings) {
  await (await db()).put('kv', s, 'settings');
}

export async function expensesOfMonth(month: string): Promise<Expense[]> {
  const list = await (await db()).getAllFromIndex('expenses', 'month', month);
  return list.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
}
export async function allExpenses(): Promise<Expense[]> {
  return (await db()).getAll('expenses');
}
export async function getExpense(id: string) {
  return (await db()).get('expenses', id);
}
export async function putExpense(e: Expense) {
  await (await db()).put('expenses', e);
}
export async function deleteExpense(id: string) {
  const d = await db();
  const e = await d.get('expenses', id);
  if (e?.photoId) await d.delete('photos', e.photoId);
  await d.delete('expenses', id);
}

export async function putPhoto(id: string, blob: Blob) {
  await (await db()).put('photos', { id, blob });
}
export async function getPhoto(id: string): Promise<Blob | undefined> {
  return (await (await db()).get('photos', id))?.blob;
}
export async function deletePhoto(id: string) {
  await (await db()).delete('photos', id);
}

export async function putArchive(a: Archive) {
  await (await db()).put('archives', a);
}
export async function getArchive(month: string) {
  return (await db()).get('archives', month);
}
export async function allArchives(): Promise<Archive[]> {
  const l = await (await db()).getAll('archives');
  return l.sort((a, b) => b.month.localeCompare(a.month));
}
export async function deleteArchive(month: string) {
  await (await db()).delete('archives', month);
}

export async function getUsage(month: string): Promise<Usage> {
  const u = (await (await db()).get('kv', 'usage:' + month)) as Usage | undefined;
  return u ?? { month, inputTokens: 0, outputTokens: 0, costUsd: 0 };
}
export async function addUsage(month: string, inputTokens: number, outputTokens: number, costUsd: number) {
  const u = await getUsage(month);
  u.inputTokens += inputTokens;
  u.outputTokens += outputTokens;
  u.costUsd += costUsd;
  await (await db()).put('kv', u, 'usage:' + month);
}

/* ---------- Sauvegarde / restauration (les données ne vivent que sur le téléphone) ---------- */

function blobToB64(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
}
async function b64ToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

export async function exportBackup(): Promise<Blob> {
  const d = await db();
  const photos = await d.getAll('photos');
  const archives = await d.getAll('archives');
  const settings = await getSettings();
  const data = {
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: { ...settings, apiKey: '' }, // la clé API n'est jamais exportée
    expenses: await d.getAll('expenses'),
    photos: await Promise.all(photos.map(async (p) => ({ id: p.id, data: await blobToB64(p.blob) }))),
    archives: await Promise.all(archives.map(async (a) => ({ ...a, pdf: await blobToB64(a.pdf) }))),
  };
  return new Blob([JSON.stringify(data)], { type: 'application/json' });
}

export async function importBackup(file: File): Promise<number> {
  const data = JSON.parse(await file.text());
  if (data?.version !== 1 || !Array.isArray(data.expenses)) throw new Error('Fichier de sauvegarde invalide');
  const d = await db();
  for (const e of data.expenses as Expense[]) await d.put('expenses', e);
  for (const p of data.photos ?? []) await d.put('photos', { id: p.id, blob: await b64ToBlob(p.data) });
  for (const a of data.archives ?? []) await d.put('archives', { ...a, pdf: await b64ToBlob(a.pdf) });
  if (data.settings) {
    const cur = await getSettings();
    await saveSettings({ ...cur, ...data.settings, apiKey: cur.apiKey });
  }
  return data.expenses.length;
}
