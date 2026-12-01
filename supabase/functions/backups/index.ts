// =============================================================================
// supabase/functions/backups: the admin's Backups page, on Supabase.
//
// Replaces server/services/backupService.js. The pages ask for the same paths
// (through admin/js/supabaseBackend.js) and get the same answers:
//
//   GET    /backups/summary                  dashboard and Site status health
//   GET    /backups                          the list, totals and limits
//   POST   /backups                          make a manual backup { includeImages, passphrase, passphraseConfirm }
//   GET    /backups/:id                      one backup
//   DELETE /backups/:id                      delete one backup and its file
//   POST   /backups/:id/download-ticket      a signed link, valid for 60 seconds
//   POST   /backups/:id/restore-session      start restoring a saved backup
//   GET    /backups/automatic                the monthly backup settings and state
//   PUT    /backups/automatic                { enabled, keep, includeImages }
//   POST   /backups/restore/upload           { path } of a file the browser put in restore-uploads/
//   POST   /backups/restore/inspect          { sessionId, passphrase }
//   POST   /backups/restore/apply            { sessionId, passphrase, adminPassword, confirmText, restoreImages }
//   GET    /backups/restore/jobs/:id         how a restore ended
//   DELETE /backups/restore/sessions/:id     cancel a restore
//   POST   /backups/cron                     the hourly check, from pg_cron, with the cron key
//
// Every path except /cron needs a signed-in admin (a user listed in public.admins).
// The function is deployed with verify_jwt off so pg_cron can call /cron; it checks
// the admin itself for everything else.
//
// The file (.rtwcbackup) is encrypted with AES-256-GCM. The key is made from the
// passphrase with PBKDF2-SHA256 (600,000 rounds) and a new random salt per file.
// A key check value tells a wrong passphrase apart from a damaged file. Inside is
// a gzip-compressed JSON document: a manifest, the rows of every content table,
// and the uploaded images when they were included. The admins table and the list
// of backups are never in a backup.
//
// Secrets: BACKUP_PASSPHRASE (automatic backups, at least 12 characters), and
// GMAIL_USER / GMAIL_APP_PASSWORD / ADMIN_NOTIFICATION_EMAIL for the failure email.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import nodemailer from 'npm:nodemailer@6.9.16';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const APP_VERSION = '2026.12.01-supabase';
const BUCKET = 'backups';
const MEDIA_BUCKET = 'media';
const MAX_BYTES = 50 * 1024 * 1024; // the backups bucket's file size limit
const MIN_PASSPHRASE_LENGTH = 12;
const MAX_PASSPHRASE_BYTES = 1024;
const PBKDF2_ROUNDS = 600_000;
const SESSION_MINUTES = 15;
const RUNNING_LIMIT_MINUTES = 10; // a run still "running" after this was cut off
const PRE_RESTORE_KEEP = 3;
const KEEP_MIN = 2;
const KEEP_MAX = 24;
const DEFAULT_KEEP = 6;
const AUTO_MAX_ATTEMPTS = 3;
const HOUR_MS = 60 * 60 * 1000;
const RECENT_MS = 35 * 24 * HOUR_MS;
const RANDOM_ID = /^[a-f0-9]{32}$/;
const UPLOAD_NAME = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const KINDS: Record<string, string> = { manual: 'manual', automatic: 'automatic', pre_restore: 'before-restore' };

/** The content tables and their columns, in restore order. A change here changes the schema version. */
const TABLES: Record<string, string[]> = {
  site_settings: ['setting_key', 'setting_value', 'is_public', 'updated_at'],
  ministries: ['id', 'name', 'slug', 'description', 'meeting_time', 'icon_url', 'display_order', 'created_at'],
  leadership: ['id', 'name', 'role', 'ministry_id', 'photo_url', 'bio', 'display_order', 'created_at'],
  sermons: ['id', 'title', 'speaker', 'description', 'video_url', 'thumbnail_url', 'sermon_date', 'created_at'],
  events: ['id', 'title', 'description', 'event_date', 'event_time', 'location', 'category', 'created_at'],
  contact_messages: ['id', 'name', 'email', 'message', 'status', 'created_at'],
  prayer_requests: ['id', 'name', 'request_text', 'is_private', 'status', 'created_at'],
  newsletter_subscribers: ['id', 'email', 'subscribed_at'],
};

const MAGIC = new TextEncoder().encode('RTWCSB01'); // 8 bytes
const FORMAT_VERSION = 1;
const MANIFEST_FORMAT = 'rtwc-supabase-backup';

const MESSAGES = {
  busy: 'A backup is already running. Wait for it to finish, then try again.',
  tooLarge: `The backup became larger than the limit of ${Math.round(MAX_BYTES / (1024 * 1024))} MB, so it was stopped.`,
  database: 'The database could not be read for the backup.',
  generic: 'The backup could not be completed.',
  interrupted: 'The backup stopped before it finished.',
  otherSchema: 'This backup was made with a different version of the website database, so it cannot be restored here. Nothing was changed.',
  sessionEnded: 'This restore has expired or was already used. Choose the backup file again.',
  notInspected: 'Check the file with its passphrase before restoring it.',
  noAutoPassphrase: 'Automatic backups cannot be switched on because BACKUP_PASSPHRASE is not set in Supabase (Edge Functions > Secrets), or is shorter than 12 characters.',
  autoOnNoPassphrase: 'The automatic monthly backup is switched on, but BACKUP_PASSPHRASE is not set in Supabase, so it cannot run.',
};
const FILE_MESSAGES: Record<string, string> = {
  not_backup: 'This is not a Royal Temple backup file.',
  unsupported: 'This backup file was made by a newer version of the website and cannot be opened here.',
  wrong_passphrase: 'The passphrase is not correct for this backup file.',
  damaged: 'The backup file has been changed or damaged, so it cannot be opened.',
  rows: 'Some rows in the backup file do not match the database, so it cannot be restored.',
};

class Stop extends Error {
  constructor(message: string, public status = 400, public field = '') { super(message); }
}
class FileError extends Error {
  constructor(public reason: string) { super(FILE_MESSAGES[reason] || FILE_MESSAGES.damaged); }
}

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
const ok = (data: unknown, message: string, status = 200) => reply(status, { success: true, data, message });
const fail = (status: number, message: string, data: unknown = null) => reply(status, { success: false, data, message });
const fieldError = (field: string, message: string, status = 400) =>
  reply(status, { success: false, message, data: { errors: [{ field, message }] } });

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (data: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
const byteLength = (text: string) => new TextEncoder().encode(text).length;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function streamBytes(input: Uint8Array, transform: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  const stream = new Blob([input]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const gzip = (bytes: Uint8Array) => streamBytes(bytes, new CompressionStream('gzip'));
const gunzip = (bytes: Uint8Array) => streamBytes(bytes, new DecompressionStream('gzip'));

async function schemaVersion(): Promise<string> {
  return (await sha256(new TextEncoder().encode(JSON.stringify(TABLES)))).slice(0, 16);
}

function autoPassphrase(): string | null {
  const value = Deno.env.get('BACKUP_PASSPHRASE') || '';
  return value.length >= MIN_PASSPHRASE_LENGTH ? value : null;
}

// ---------------------------------------------------------------------------
// Encryption
//   MAGIC(8) | version(1) | salt(16) | iv(12) | keyCheck(32) | AES-GCM ciphertext
// ---------------------------------------------------------------------------
async function deriveKey(passphrase: string, salt: Uint8Array) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ROUNDS }, material, 256));
  const key = await crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const check = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...new TextEncoder().encode('rtwc-key-check:'), ...bits])));
  return { key, check };
}

async function seal(plain: Uint8Array, passphrase: string): Promise<Uint8Array> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { key, check } = await deriveKey(passphrase, salt);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: MAGIC }, key, plain));
  const out = new Uint8Array(8 + 1 + 16 + 12 + 32 + sealed.length);
  out.set(MAGIC, 0);
  out[8] = FORMAT_VERSION;
  out.set(salt, 9);
  out.set(iv, 25);
  out.set(check, 37);
  out.set(sealed, 69);
  return out;
}

async function open(file: Uint8Array, passphrase: string): Promise<Uint8Array> {
  if (file.length < 69 + 16 || !MAGIC.every((b, i) => file[i] === b)) throw new FileError('not_backup');
  if (file[8] !== FORMAT_VERSION) throw new FileError(file[8] > FORMAT_VERSION ? 'unsupported' : 'not_backup');
  const { key, check } = await deriveKey(passphrase, file.subarray(9, 25));
  if (!check.every((b, i) => file[37 + i] === b)) throw new FileError('wrong_passphrase');
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: file.subarray(25, 37), additionalData: MAGIC }, key, file.subarray(69)));
  } catch {
    throw new FileError('damaged');
  }
}

// ---------------------------------------------------------------------------
// Making a backup
// ---------------------------------------------------------------------------
async function readTable(table: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const order = table === 'site_settings' ? 'setting_key' : 'id';
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(TABLES[table].join(',')).order(order).range(from, from + 999);
    if (error) throw new Stop(MESSAGES.database, 500);
    rows.push(...(data as unknown as Record<string, unknown>[]));
    if (!data || data.length < 1000) return rows;
  }
}

async function listUploads(): Promise<{ name: string; size: number }[]> {
  const files: { name: string; size: number }[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.storage.from(MEDIA_BUCKET).list('', { limit: 1000, offset });
    if (error) throw new Stop(MESSAGES.generic, 500);
    data.filter((file) => UPLOAD_NAME.test(file.name)).forEach((file) => files.push({ name: file.name, size: Number(file.metadata?.size) || 0 }));
    if (data.length < 1000) return files;
  }
}

async function buildDocument(kind: string, includeImages: boolean) {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const table of Object.keys(TABLES)) tables[table] = await readTable(table);
  const images: { name: string; contentType: string; data: string; sha256: string }[] = [];
  if (includeImages) {
    let total = 0;
    for (const file of await listUploads()) {
      total += file.size;
      if (total > MAX_BYTES) throw new Stop(MESSAGES.tooLarge, 413);
      const { data, error } = await db.storage.from(MEDIA_BUCKET).download(file.name);
      if (error || !data) throw new Stop('An image could not be read for the backup. Try again.', 500);
      const bytes = new Uint8Array(await data.arrayBuffer());
      images.push({ name: file.name, contentType: data.type || 'application/octet-stream', data: toBase64(bytes), sha256: await sha256(bytes) });
    }
  }
  const tableCounts: Record<string, number> = {};
  Object.entries(tables).forEach(([table, rows]) => { tableCounts[table] = rows.length; });
  const manifest = {
    format: MANIFEST_FORMAT,
    formatVersion: 1,
    appVersion: APP_VERSION,
    schemaVersion: await schemaVersion(),
    createdAt: new Date().toISOString(),
    kind,
    tableCounts,
    includesImages: includeImages,
    imageCount: images.length,
    tablesSha256: await sha256(new TextEncoder().encode(JSON.stringify(tables))),
  };
  return { manifest, tables, images };
}

function newFilename(kind: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `rtwc-backup-${stamp}-${KINDS[kind]}-${randomHex(4)}.rtwcbackup`;
}

/** Makes one backup and records it. Returns the backup_runs row. Throws Stop on failure (the row says failed). */
async function makeBackup(kind: string, includeImages: boolean, passphrase: string, periodKey: string | null = null, existingRunId: number | null = null) {
  const filename = newFilename(kind);
  let runId = existingRunId;
  if (runId) {
    await db.from('backup_runs').update({ status: 'running', filename, includes_images: includeImages, error_message: null, started_at: new Date().toISOString(), finished_at: null }).eq('id', runId);
  } else {
    const { data, error } = await db.from('backup_runs')
      .insert({ kind, period_key: periodKey, status: 'running', filename, includes_images: includeImages, started_at: new Date().toISOString() })
      .select('id').single();
    if (error) throw new Stop(error.code === '23505' ? MESSAGES.busy : MESSAGES.database, error.code === '23505' ? 409 : 500);
    runId = data.id;
  }
  try {
    const document = await buildDocument(kind, includeImages);
    const file = await seal(await gzip(new TextEncoder().encode(JSON.stringify(document))), passphrase);
    if (file.length > MAX_BYTES) throw new Stop(MESSAGES.tooLarge, 413);
    const { error: uploadError } = await db.storage.from(BUCKET).upload(`runs/${filename}`, file, { contentType: 'application/octet-stream', upsert: false });
    if (uploadError) throw new Stop(MESSAGES.generic, 500);
    const { data: run } = await db.from('backup_runs').update({
      status: 'success',
      size_bytes: file.length,
      table_counts: document.manifest.tableCounts,
      image_count: document.manifest.imageCount,
      sha256: await sha256(file),
      finished_at: new Date().toISOString(),
    }).eq('id', runId).select().single();
    return run;
  } catch (error) {
    const message = error instanceof Stop ? error.message : MESSAGES.generic;
    console.error('Backup failed.', { kind, message: error instanceof Error ? error.message : String(error) });
    await db.from('backup_runs').update({ status: 'failed', error_message: message.slice(0, 255), finished_at: new Date().toISOString() }).eq('id', runId);
    throw error instanceof Stop ? error : new Stop(message, 500);
  }
}

async function deleteRun(run: { id: number; filename: string }) {
  await db.storage.from(BUCKET).remove([`runs/${run.filename}`]);
  await db.from('backup_runs').update({ deleted_at: new Date().toISOString() }).eq('id', run.id);
}

async function pruneKept(kind: string, keep: number) {
  const { data } = await db.from('backup_runs').select('id, filename').eq('kind', kind).eq('status', 'success').is('deleted_at', null)
    .order('started_at', { ascending: false }).order('id', { ascending: false });
  for (const run of (data || []).slice(keep)) await deleteRun(run);
}

/** Marks runs that have been "running" too long as failed, so the page never waits for ever. */
async function closeAbandonedRuns() {
  const before = new Date(Date.now() - RUNNING_LIMIT_MINUTES * 60 * 1000).toISOString();
  await db.from('backup_runs').update({ status: 'failed', error_message: MESSAGES.interrupted, finished_at: new Date().toISOString() })
    .eq('status', 'running').lt('started_at', before);
}

async function isBusy(): Promise<boolean> {
  const since = new Date(Date.now() - RUNNING_LIMIT_MINUTES * 60 * 1000).toISOString();
  const { count } = await db.from('backup_runs').select('id', { count: 'exact', head: true }).eq('status', 'running').gte('started_at', since);
  return (count || 0) > 0;
}

// ---------------------------------------------------------------------------
// The list, one backup, and the health summary
// ---------------------------------------------------------------------------
type Run = Record<string, any>; // deno-lint-ignore no-explicit-any

async function storedFiles(): Promise<Set<string>> {
  const names = new Set<string>();
  for (let offset = 0; ; offset += 1000) {
    const { data } = await db.storage.from(BUCKET).list('runs', { limit: 1000, offset });
    (data || []).forEach((file) => names.add(file.name));
    if (!data || data.length < 1000) return names;
  }
}

function toPublic(run: Run, fileAvailable: boolean) {
  const counts = run.table_counts || {};
  return {
    id: run.id,
    kind: run.kind,
    status: run.status,
    sizeBytes: run.size_bytes,
    includesImages: run.includes_images,
    tableCounts: counts,
    tableCount: Object.keys(counts).length,
    totalRows: Object.values(counts).reduce((sum: number, rows) => sum + (Number(rows) || 0), 0),
    imageCount: run.image_count,
    sha256: run.sha256,
    errorMessage: run.error_message,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    downloadedAt: run.downloaded_at,
    fileAvailable,
  };
}

async function findRun(id: number): Promise<Run | null> {
  const { data } = await db.from('backup_runs').select('*').eq('id', id).is('deleted_at', null).maybeSingle();
  return data;
}

async function listBackups() {
  await closeAbandonedRuns();
  const [{ data: runs, error }, files, uploads] = await Promise.all([
    db.from('backup_runs').select('*').is('deleted_at', null).order('started_at', { ascending: false }).order('id', { ascending: false }).limit(200),
    storedFiles(),
    listUploads().catch(() => []),
  ]);
  if (error) throw new Stop(MESSAGES.database, 500);
  const items = (runs || []).map((run) => toPublic(run, run.status === 'success' && files.has(run.filename)));
  const kept = items.filter((item) => item.fileAvailable);
  return {
    items,
    totals: { count: kept.length, totalBytes: kept.reduce((sum, item) => sum + (Number(item.sizeBytes) || 0), 0) },
    freeBytes: null,
    uploads: { count: uploads.length, bytes: uploads.reduce((sum, file) => sum + file.size, 0) },
    running: items.some((item) => item.status === 'running'),
    limits: { maxBytes: MAX_BYTES, minPassphraseLength: MIN_PASSPHRASE_LENGTH },
  };
}

async function getAutoSettings() {
  const { data } = await db.from('site_settings').select('setting_key, setting_value')
    .in('setting_key', ['backup_auto_enabled', 'backup_keep_auto', 'backup_auto_images']);
  const values: Record<string, string> = {};
  (data || []).forEach((row) => { values[row.setting_key] = row.setting_value; });
  const keep = Number(values.backup_keep_auto);
  return {
    enabled: values.backup_auto_enabled === '1',
    keep: Number.isInteger(keep) && keep >= KEEP_MIN && keep <= KEEP_MAX ? keep : DEFAULT_KEEP,
    includeImages: values.backup_auto_images === '1',
  };
}

const periodKeyOf = (date: Date) => date.toISOString().slice(0, 7);

async function automaticRow(periodKey: string): Promise<Run | null> {
  const { data } = await db.from('backup_runs').select('*').eq('kind', 'automatic').eq('period_key', periodKey).maybeSingle();
  return data;
}

function nextAutomaticRun(now: Date, settings: { enabled: boolean }, row: Run | null) {
  if (!settings.enabled || !autoPassphrase()) return null;
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const nextMonth = new Date(Date.UTC(year, month + 1, 1, 2, 0, 0)).toISOString();
  const dueFrom = new Date(Date.UTC(year, month, 1, 2, 0, 0));
  if (row && (row.status === 'success' || (row.status === 'failed' && row.attempts >= AUTO_MAX_ATTEMPTS))) return { at: nextMonth, soon: false, running: false };
  if (now < dueFrom) return { at: dueFrom.toISOString(), soon: false, running: false };
  if (row && row.status === 'running') return { at: null, soon: true, running: true };
  if (row && row.status === 'failed') {
    const retry = Date.parse(row.started_at) + HOUR_MS;
    if (retry > now.getTime()) return { at: new Date(retry).toISOString(), soon: false, running: false };
  }
  return { at: null, soon: true, running: false };
}

async function autoStatus(now = new Date()) {
  const settings = await getAutoSettings();
  const row = await automaticRow(periodKeyOf(now));
  const { data: last } = await db.from('backup_runs').select('*').eq('kind', 'automatic').in('status', ['success', 'failed'])
    .order('started_at', { ascending: false }).limit(1).maybeSingle();
  return {
    ...settings,
    keepLimits: { min: KEEP_MIN, max: KEEP_MAX },
    passphraseSet: Boolean(autoPassphrase()),
    next: nextAutomaticRun(now, settings, row),
    lastResult: last ? { status: last.status, startedAt: last.started_at, finishedAt: last.finished_at, errorMessage: last.error_message, attempts: last.attempts } : null,
  };
}

const HEALTH_LABELS: Record<string, string> = { ok: 'OK', needs_attention: 'Needs attention', not_set_up: 'Not set up' };

async function healthSummary(now = new Date()) {
  const settings = await getAutoSettings();
  const [{ data: latest }, { data: lastDownload }, { data: lastAuto }, files] = await Promise.all([
    db.from('backup_runs').select('*').eq('status', 'success').is('deleted_at', null).order('started_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('backup_runs').select('downloaded_at').not('downloaded_at', 'is', null).order('downloaded_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('backup_runs').select('*').eq('kind', 'automatic').in('status', ['success', 'failed']).order('started_at', { ascending: false }).limit(1).maybeSingle(),
    storedFiles(),
  ]);
  const recent = (iso: string | null) => Boolean(iso) && now.getTime() - Date.parse(iso as string) <= RECENT_MS;
  const autoFailedLast = lastAuto && lastAuto.status === 'failed' && (!latest || Date.parse(lastAuto.started_at) > Date.parse(latest.started_at));

  let status = 'ok';
  let message = 'A backup was made in the last 35 days.';
  if (settings.enabled && !autoPassphrase()) {
    status = 'needs_attention';
    message = MESSAGES.autoOnNoPassphrase;
  } else if (autoFailedLast) {
    status = 'needs_attention';
    message = `The last automatic backup did not finish. ${lastAuto.error_message || ''} Make a backup on the Backups page, or wait for the next try.`.replace(/\s+/g, ' ').trim();
  } else if (!latest && !settings.enabled) {
    status = 'not_set_up';
    message = 'No backup has been made yet. Make one on the Backups page, or switch on the automatic monthly backup there.';
  } else if (!latest) {
    status = 'needs_attention';
    message = 'No backup has finished yet. Make one on the Backups page.';
  } else if (!recent(latest.started_at)) {
    status = 'needs_attention';
    message = 'The newest backup is more than 35 days old. Make a new one on the Backups page.';
  }
  const lastDownloadAt = lastDownload ? lastDownload.downloaded_at : null;
  return {
    status,
    label: HEALTH_LABELS[status],
    message,
    latest: latest ? { id: latest.id, kind: latest.kind, startedAt: latest.started_at, fileAvailable: files.has(latest.filename) } : null,
    lastDownloadAt,
    downloadNotice: !recent(lastDownloadAt),
  };
}

function downloadName(run: Run): string {
  const stamp = String(run.started_at || '').slice(0, 16).replace('T', '-').replace(':', '');
  const safe = /^\d{4}-\d{2}-\d{2}-\d{4}$/.test(stamp) ? stamp : 'undated';
  return `rtwc-backup-${safe}-${KINDS[run.kind] || 'manual'}.rtwcbackup`;
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------
async function openSession(userId: string, source: 'upload' | 'saved', storagePath: string, sizeBytes: number, runId: number | null = null) {
  // Old sessions and their uploaded files are cleared first.
  const { data: old } = await db.from('backup_restore_sessions').select('id, storage_path, source').lt('expires_at', new Date().toISOString());
  for (const session of old || []) {
    if (session.source === 'upload') await db.storage.from(BUCKET).remove([session.storage_path]);
    await db.from('backup_restore_sessions').delete().eq('id', session.id);
  }
  const id = randomHex(16);
  const expiresAt = new Date(Date.now() + SESSION_MINUTES * 60 * 1000).toISOString();
  const { error } = await db.from('backup_restore_sessions').insert({
    id, user_id: userId, source, storage_path: storagePath, backup_run_id: runId, size_bytes: sizeBytes, expires_at: expiresAt,
  });
  if (error) throw new Stop(MESSAGES.generic, 500);
  return { sessionId: id, expiresAt, sizeBytes };
}

async function findSession(id: unknown, userId: string) {
  if (typeof id !== 'string' || !RANDOM_ID.test(id)) throw new Stop(MESSAGES.sessionEnded, 410);
  const { data } = await db.from('backup_restore_sessions').select('*').eq('id', id).eq('user_id', userId).maybeSingle();
  if (!data || Date.parse(data.expires_at) < Date.now()) throw new Stop(MESSAGES.sessionEnded, 410);
  return data;
}

async function endSession(session: Run) {
  if (session.source === 'upload') await db.storage.from(BUCKET).remove([session.storage_path]);
  await db.from('backup_restore_sessions').delete().eq('id', session.id);
}

/** Reads, decrypts and checks the whole file. Returns the document and its summary. */
async function readFile(session: Run, passphrase: string) {
  const { data, error } = await db.storage.from(BUCKET).download(session.storage_path);
  if (error || !data) throw new Stop(MESSAGES.sessionEnded, 410);
  const file = new Uint8Array(await data.arrayBuffer());
  let document;
  try {
    document = JSON.parse(new TextDecoder().decode(await gunzip(await open(file, passphrase))));
  } catch (error) {
    throw error instanceof FileError ? error : new FileError('damaged');
  }
  const { manifest, tables, images } = document || {};
  if (!manifest || manifest.format !== MANIFEST_FORMAT || !tables || typeof tables !== 'object') throw new FileError('damaged');
  if (manifest.formatVersion !== 1) throw new FileError('unsupported');
  if (manifest.schemaVersion !== await schemaVersion()) throw new Stop(MESSAGES.otherSchema, 422);
  if (manifest.tablesSha256 !== await sha256(new TextEncoder().encode(JSON.stringify(tables)))) throw new FileError('damaged');

  // Every table, and every row with exactly the expected columns and plain values.
  for (const [table, columns] of Object.entries(TABLES)) {
    const rows = tables[table];
    if (!Array.isArray(rows)) throw new FileError('rows');
    const expected = [...columns].sort().join('\n');
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new FileError('rows');
      if (Object.keys(row).sort().join('\n') !== expected) throw new FileError('rows');
      if (Object.values(row).some((value) => value !== null && !['string', 'number', 'boolean'].includes(typeof value))) throw new FileError('rows');
    }
  }
  if (Object.keys(tables).length !== Object.keys(TABLES).length) throw new FileError('rows');
  const imageList = Array.isArray(images) ? images : [];
  if (imageList.length !== (Number(manifest.imageCount) || 0)) throw new FileError('damaged');
  for (const image of imageList) {
    if (!image || !UPLOAD_NAME.test(String(image.name)) || typeof image.data !== 'string') throw new FileError('damaged');
  }

  const counts = manifest.tableCounts || {};
  const summary = {
    createdAt: manifest.createdAt,
    kind: manifest.kind,
    appVersion: manifest.appVersion,
    schemaVersion: manifest.schemaVersion,
    tableCounts: counts,
    tableCount: Object.keys(counts).length,
    totalRows: Object.values(counts).reduce((sum: number, rows) => sum + (Number(rows) || 0), 0),
    includesImages: Boolean(manifest.includesImages),
    imageCount: Number(manifest.imageCount) || 0,
    sizeBytes: file.length,
  };
  return { tables, images: imageList, summary };
}

function checkRestorePassphrase(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1) throw new Stop('Enter the passphrase of the backup file.', 400, 'passphrase');
  if (byteLength(value) > MAX_PASSPHRASE_BYTES) throw new Stop('The passphrase is too long.', 400, 'passphrase');
  return value;
}

async function inspect(userId: string, body: Run) {
  const session = await findSession(body.sessionId, userId);
  const passphrase = checkRestorePassphrase(body.passphrase);
  const { summary } = await readFile(session, passphrase);
  await db.from('backup_restore_sessions').update({ inspected: true }).eq('id', session.id);
  return summary;
}

async function apply(user: { id: string; email?: string }, body: Run) {
  const session = await findSession(body.sessionId, user.id);
  const passphrase = checkRestorePassphrase(body.passphrase);
  if (typeof body.adminPassword !== 'string' || body.adminPassword.length < 1 || body.adminPassword.length > 1000) {
    throw new Stop('Enter your admin password.', 400, 'adminPassword');
  }
  if (body.confirmText !== 'RESTORE') throw new Stop('Type RESTORE in capital letters to confirm.', 400, 'confirmText');
  if (body.restoreImages !== undefined && typeof body.restoreImages !== 'boolean') throw new Stop('Choose whether to restore the images.', 400, 'restoreImages');
  if (!session.inspected) throw new Stop(MESSAGES.notInspected, 400);

  // The admin password is checked by signing in with it. Supabase counts wrong attempts.
  const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: signInError } = await anon.auth.signInWithPassword({ email: user.email || '', password: body.adminPassword });
  if (signInError) throw new Stop('The admin password is not correct. Nothing was changed.', 400, 'adminPassword');

  // The file is read and checked again before anything changes. A wrong passphrase
  // or a damaged file is answered here, like on the check step, and nothing starts.
  const file = await readFile(session, passphrase);

  const jobId = session.id;
  const setJob = (fields: Record<string, unknown>) => db.from('backup_restore_sessions').update(fields).eq('id', jobId);
  await setJob({ job_status: 'running', job_step: 'checking', job_message: '' });

  try {
    await setJob({ job_step: 'safety' });
    const safety = await makeBackup('pre_restore', false, passphrase);
    await setJob({ job_step: 'data', pre_restore_id: safety.id });

    const { error } = await db.rpc('restore_content', { payload: file.tables });
    if (error) {
      console.error('Restore failed in the database.', { code: error.code });
      throw new Stop('The restore could not be completed, so nothing was changed.', 500);
    }

    let images = null;
    if (body.restoreImages === true && file.images.length > 0) {
      await setJob({ job_step: 'images' });
      let written = 0;
      let skipped = 0;
      for (const image of file.images) {
        const { error: uploadError } = await db.storage.from(MEDIA_BUCKET)
          .upload(image.name, fromBase64(image.data), { contentType: image.contentType || 'application/octet-stream', upsert: false });
        if (uploadError) skipped += 1;
        else written += 1;
      }
      images = { written, skipped };
    }
    await pruneKept('pre_restore', PRE_RESTORE_KEEP).catch(() => undefined);
    await setJob({
      job_status: 'success',
      job_images: images,
      job_message: 'The backup has been restored. A safety backup of the data from before the restore is in the list as "Before restore".',
      expires_at: new Date(Date.now() + SESSION_MINUTES * 60 * 1000).toISOString(),
    });
    if (session.source === 'upload') await db.storage.from(BUCKET).remove([session.storage_path]);
  } catch (error) {
    await setJob({ job_status: 'failed', job_message: error instanceof Stop ? error.message : 'The restore could not be completed, so nothing was changed.' });
  }
  return { jobId };
}

async function job(userId: string, id: string) {
  if (!RANDOM_ID.test(id)) throw new Stop('That restore is not known. Reload the page to see the list of backups.', 404);
  const { data } = await db.from('backup_restore_sessions').select('*').eq('id', id).eq('user_id', userId).maybeSingle();
  if (!data || !data.job_status) throw new Stop('That restore is not known. Reload the page to see the list of backups.', 404);
  return { jobId: data.id, status: data.job_status, step: data.job_step, message: data.job_message, preRestoreId: data.pre_restore_id, images: data.job_images };
}

// ---------------------------------------------------------------------------
// The automatic monthly backup
// ---------------------------------------------------------------------------
async function sendFailureEmail(periodKey: string, message: string, attempts: number) {
  const user = Deno.env.get('GMAIL_USER');
  const pass = Deno.env.get('GMAIL_APP_PASSWORD');
  if (!user || !pass) return;
  const next = attempts < AUTO_MAX_ATTEMPTS
    ? `It will be tried again in about an hour (attempt ${attempts} of ${AUTO_MAX_ATTEMPTS}).`
    : `It has been tried ${AUTO_MAX_ATTEMPTS} times and will not be tried again until next month.`;
  try {
    const transporter = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
    await transporter.sendMail({
      from: `"Royal Temple Worship Centre website" <${user}>`,
      to: Deno.env.get('ADMIN_NOTIFICATION_EMAIL') || user,
      subject: 'The automatic website backup did not finish',
      text: [
        `The automatic monthly backup of the Royal Temple Worship Centre website for ${periodKey} did not finish.`, '',
        `Reason: ${message}`, '', next, '',
        'Sign in to the website admin and open Backups for details, or make a backup by hand there.',
      ].join('\n'),
    });
  } catch (error) {
    console.error('The backup failure email could not be sent.', { message: error instanceof Error ? error.message : String(error) });
  }
}

async function runAutomaticIfDue(now = new Date()): Promise<string> {
  await closeAbandonedRuns();
  const passphrase = autoPassphrase();
  if (!passphrase) return 'no_passphrase';
  const settings = await getAutoSettings();
  if (!settings.enabled) return 'off';
  if (now.getUTCDate() === 1 && now.getUTCHours() < 2) return 'not_due';
  const periodKey = periodKeyOf(now);
  const row = await automaticRow(periodKey);
  if (row && row.status !== 'failed') return row.status === 'running' ? 'running' : 'done';
  if (row && row.attempts >= AUTO_MAX_ATTEMPTS) return 'gave_up';
  if (row && Date.parse(row.started_at) + HOUR_MS > now.getTime()) return 'waiting';
  if (await isBusy()) return 'busy';
  if (row) await db.from('backup_runs').update({ attempts: row.attempts + 1 }).eq('id', row.id);
  try {
    await makeBackup('automatic', settings.includeImages, passphrase, periodKey, row ? row.id : null);
  } catch (error) {
    await sendFailureEmail(periodKey, error instanceof Error ? error.message : MESSAGES.generic, row ? row.attempts + 1 : 1);
    return 'failed';
  }
  await pruneKept('automatic', settings.keep);
  return 'success';
}

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------
async function signedInAdmin(request: Request) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: admin } = await db.from('admins').select('user_id').eq('user_id', data.user.id).maybeSingle();
  return admin ? data.user : null;
}

async function cronKeyMatches(request: Request): Promise<boolean> {
  const sent = request.headers.get('x-backup-cron') || '';
  if (!/^[a-f0-9]{64}$/.test(sent)) return false;
  const { data } = await db.from('backup_cron_key').select('key').maybeSingle();
  if (!data) return false;
  // Compared in constant time.
  let difference = 0;
  for (let i = 0; i < 64; i += 1) difference |= sent.charCodeAt(i) ^ data.key.charCodeAt(i);
  return difference === 0;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^.*?\/backups(?=\/|$)/, '') || '/';
  const method = request.method;
  const body: Run = ['POST', 'PUT'].includes(method) ? await request.json().catch(() => ({})) : {};

  if (path === '/cron' && method === 'POST') {
    if (!(await cronKeyMatches(request))) return fail(401, 'Not allowed.');
    const result = await runAutomaticIfDue();
    console.info('Automatic backup check.', { result });
    return ok({ result }, 'Checked.');
  }

  const user = await signedInAdmin(request);
  if (!user) return fail(401, 'Your session expired. Please log in again.');

  if (path === '/summary' && method === 'GET') return ok(await healthSummary(), 'Backup summary fetched.');
  if (path === '/' && method === 'GET') return ok(await listBackups(), 'Backups fetched.');

  if (path === '/' && method === 'POST') {
    if (body.includeImages !== undefined && typeof body.includeImages !== 'boolean') return fieldError('includeImages', 'Choose whether to include the images.');
    if (typeof body.passphrase !== 'string') return fieldError('passphrase', `Enter a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`);
    if (body.passphrase.length < MIN_PASSPHRASE_LENGTH) return fieldError('passphrase', `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`);
    if (byteLength(body.passphrase) > MAX_PASSPHRASE_BYTES) return fieldError('passphrase', 'The passphrase is too long. Use a shorter one.');
    if (body.passphraseConfirm !== body.passphrase) return fieldError('passphraseConfirm', 'The two passphrases are not the same.');
    await closeAbandonedRuns();
    if (await isBusy()) return fail(409, MESSAGES.busy);
    const run = await makeBackup('manual', body.includeImages === true, body.passphrase);
    return ok({ backup: toPublic(run, true) }, 'The backup has been made.', 202);
  }

  if (path === '/automatic' && method === 'GET') return ok(await autoStatus(), 'Automatic backup settings fetched.');
  if (path === '/automatic' && method === 'PUT') {
    if (typeof body.enabled !== 'boolean') return fieldError('enabled', 'Choose whether automatic backups are on.');
    if (!Number.isInteger(body.keep) || body.keep < KEEP_MIN || body.keep > KEEP_MAX) return fieldError('keep', 'Keep from 2 to 24 automatic backups.');
    if (typeof body.includeImages !== 'boolean') return fieldError('includeImages', 'Choose whether to include the images.');
    if (body.enabled && !autoPassphrase()) return fail(400, MESSAGES.noAutoPassphrase);
    const rows = [
      { setting_key: 'backup_auto_enabled', setting_value: body.enabled ? '1' : '0', is_public: false },
      { setting_key: 'backup_keep_auto', setting_value: String(body.keep), is_public: false },
      { setting_key: 'backup_auto_images', setting_value: body.includeImages ? '1' : '0', is_public: false },
    ];
    const { error } = await db.from('site_settings').upsert(rows, { onConflict: 'setting_key' });
    if (error) return fail(500, MESSAGES.database);
    return ok(await autoStatus(), 'Automatic backup settings saved.');
  }

  if (path === '/restore/upload' && method === 'POST') {
    const storagePath = String(body.path || '');
    if (!/^restore-uploads\/[a-f0-9]{32}\.rtwcbackup$/.test(storagePath)) return fail(400, 'Choose a backup file. Its name ends in .rtwcbackup.');
    const { data: info } = await db.storage.from(BUCKET).list('restore-uploads', { search: storagePath.split('/')[1] });
    const file = (info || []).find((entry) => `restore-uploads/${entry.name}` === storagePath);
    if (!file) return fail(400, 'The file could not be uploaded. Try again.');
    const session = await openSession(user.id, 'upload', storagePath, Number(file.metadata?.size) || 0);
    return ok(session, 'The file was uploaded. Enter its passphrase to check it.', 201);
  }
  if (path === '/restore/inspect' && method === 'POST') {
    return ok({ summary: await inspect(user.id, body) }, 'The file was checked and can be restored.');
  }
  if (path === '/restore/apply' && method === 'POST') {
    return ok(await apply(user, body), 'The restore has started.', 202);
  }
  let match = path.match(/^\/restore\/jobs\/([a-f0-9]{32})$/);
  if (match && method === 'GET') return ok(await job(user.id, match[1]), 'Restore progress fetched.');
  match = path.match(/^\/restore\/sessions\/([^/]+)$/);
  if (match && method === 'DELETE') {
    const session = await findSession(match[1], user.id).catch(() => null);
    if (session) await endSession(session);
    return ok(null, 'The restore was cancelled. Nothing was changed.');
  }

  match = path.match(/^\/(\d{1,10})(\/download-ticket|\/restore-session)?$/);
  if (match) {
    const run = await findRun(Number(match[1]));
    const action = match[2] || '';
    if (action === '' && method === 'GET') {
      if (!run) return fail(404, 'That backup does not exist.');
      const files = await storedFiles();
      return ok({ backup: toPublic(run, run.status === 'success' && files.has(run.filename)) }, 'Backup fetched.');
    }
    if (action === '' && method === 'DELETE') {
      if (!run) return fail(404, 'That backup does not exist.');
      await deleteRun(run);
      return ok(null, 'Backup deleted.');
    }
    if (action === '/download-ticket' && method === 'POST') {
      if (!run || run.status !== 'success') return fail(404, 'That backup cannot be downloaded. Reload the page and try again.');
      const { data, error } = await db.storage.from(BUCKET).createSignedUrl(`runs/${run.filename}`, 60, { download: downloadName(run) });
      if (error || !data) return fail(404, 'That backup cannot be downloaded. Reload the page and try again.');
      await db.from('backup_runs').update({ downloaded_at: new Date().toISOString() }).eq('id', run.id);
      return ok({ ticket: data.signedUrl, url: data.signedUrl, expiresInSeconds: 60 }, 'Download ready.');
    }
    if (action === '/restore-session' && method === 'POST') {
      if (!run || run.status !== 'success') return fail(404, 'That backup does not exist.');
      const session = await openSession(user.id, 'saved', `runs/${run.filename}`, Number(run.size_bytes) || 0, run.id);
      return ok(session, 'Enter the passphrase of this backup to check it.', 201);
    }
  }
  return fail(404, 'Not found.');
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    return await route(request);
  } catch (error) {
    if (error instanceof FileError) {
      // A wrong passphrase can be fixed on the same file; anything else needs another file.
      return error.reason === 'wrong_passphrase' ? fieldError('passphrase', error.message) : fail(422, error.message, { fileRejected: true });
    }
    if (error instanceof Stop) return error.field ? fieldError(error.field, error.message, error.status) : fail(error.status, error.message);
    console.error('Backups request failed.', { message: error instanceof Error ? error.message : String(error) });
    return fail(500, MESSAGES.generic);
  }
});
