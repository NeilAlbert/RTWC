/**
 * admin/js/supabaseBackend.js: answers the admin's requests from Supabase.
 *
 * The admin pages still ask for paths such as GET /admin/sermons?page=2, exactly
 * as they did when a Node server answered them. Each path is handled here with
 * the Supabase client, and the answer keeps the old shape:
 *   { ok, status, data, message, errors }
 * so no page had to change. The checks and messages are the ones the server used
 * (server/routes/admin.js and its controllers). Supabase's row level security is
 * what actually protects the data; the checks here give admins clear messages.
 */

import { readList, MAX_LINES } from './verseList.js';

const auth = window.AdminAuth;
const db = auth.client;

const UNREACHABLE = 'Cannot reach the server. Please try again.';
const SESSION_EXPIRED = 'Your session expired. Please log in again.';
const FAILED = 'The server could not complete the request. Please try again.';
const NEEDS_ATTENTION = 'Some fields need attention. Nothing was saved.';
const NO_PERMISSION = 'This account is not allowed to do that. Ask another admin to check it is listed as an admin.';

const MEDIA_BUCKET = 'media';
const UPLOAD_NAME_PATTERN = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const EVENT_CATEGORIES = ['convention', 'revival', 'camp_meeting', 'anniversary', 'other'];
const LEADER_ROLES = ['pastor', 'pastors_wife', 'presiding_elder', 'secretary', 'elder', 'deacon', 'deaconess', 'ministry_leader'];
const MESSAGE_STATUSES = ['new', 'read', 'responded'];
const PRAYER_STATUSES = ['new', 'prayed_for'];
const PREVIEW_LENGTH = 140;

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------
const ok = (data, message = '', status = 200) => ({ ok: true, status, data, message, errors: [] });
const fail = (status, message, errors = []) => ({ ok: false, status, data: null, message, errors });
const invalid = (errors) => fail(400, NEEDS_ATTENTION, errors);
const notFound = (message) => fail(404, message);

/** Turns a Supabase error into an answer. An expired or refused session signs the admin out. */
function fromError(error, status) {
  const code = error && error.code;
  const text = String((error && error.message) || '');
  if (status === 0 || /failed to fetch|networkerror|load failed/i.test(text)) return fail(0, UNREACHABLE);
  if (status === 401 || code === 'PGRST301' || /jwt/i.test(text)) {
    auth.endSession('expired');
    return fail(401, SESSION_EXPIRED);
  }
  if (status === 403 || code === '42501' || /row-level security/i.test(text)) return fail(403, NO_PERMISSION);
  return fail(status || 500, FAILED);
}

// ---------------------------------------------------------------------------
// Checks, the same as server/utils/validators.js and middleware/sanitizeInput.js
// ---------------------------------------------------------------------------
function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isCalendarDate(value) {
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** Strips tags and control characters and trims, as the server did with text fields. */
function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 5000);
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';
/** An optional text field: null when empty, otherwise the cleaned text. */
const optionalText = (value) => (isBlank(value) ? null : cleanText(value));
const optionalLink = (value) => (isBlank(value) ? null : String(value).trim());

/**
 * Runs field checks in order. Each check is [field, passes, message].
 * Returns the list of { field, message } for the ones that failed.
 */
function collect(checks) {
  return checks.filter(([, passes]) => !passes).map(([field, , message]) => ({ field, message }));
}

const within = (value, min, max) => {
  const length = value === null || value === undefined ? 0 : String(value).length;
  return length >= min && length <= max;
};

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------
/** ?page and ?limit, clamped as server/utils/pagination.js did. */
function pageOf(params, defaultLimit = 20, maxLimit = 100) {
  const page = Number.parseInt(params.get('page'), 10);
  const limit = Number.parseInt(params.get('limit'), 10);
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, maxLimit) : defaultLimit;
  return { page: safePage, limit: safeLimit, from: (safePage - 1) * safeLimit, to: safePage * safeLimit - 1 };
}

const pagination = (total, page, limit) => ({ page, limit, total, totalPages: Math.ceil(total / limit) });

/** "50%" matches "50%" literally: the %, _ and \ a person typed match themselves. */
const likePattern = (phrase) => `%${String(phrase).replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/** A PostgREST or() filter that searches several columns for one phrase. */
function searchAny(columns, phrase) {
  const quoted = likePattern(phrase).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return columns.map((column) => `${column}.ilike."${quoted}"`).join(',');
}

function preview(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH - 1)}…` : flat;
}

/** Today in Ghana (GMT, no daylight saving) as YYYY-MM-DD. */
const today = () => new Date().toISOString().slice(0, 10);

/** Runs a list query with an exact count and answers one page. */
async function listPage(queryBuilder, params, noun, mapRow = (row) => row) {
  const { page, limit, from, to } = pageOf(params);
  const { data, error, count, status } = await queryBuilder.range(from, to);
  // Asking for a page past the end is not an error: it is an empty page.
  if (error && error.code === 'PGRST103') return ok({ items: [], pagination: pagination(count || 0, page, limit) }, `${noun} fetched successfully.`);
  if (error) return fromError(error, status);
  return ok({ items: data.map(mapRow), pagination: pagination(count || 0, page, limit) }, `${noun} fetched successfully.`);
}

async function single(queryBuilder, missing) {
  const { data, error, status } = await queryBuilder.maybeSingle();
  if (error) return fromError(error, status);
  if (!data) return notFound(missing);
  return ok(data);
}

async function removeRow(table, id, missing, done) {
  const { data, error, status } = await db.from(table).delete().eq('id', id).select('id');
  if (error) return fromError(error, status);
  if (!data || data.length === 0) return notFound(missing);
  return ok(null, done);
}

// ---------------------------------------------------------------------------
// Sermons
// ---------------------------------------------------------------------------
function sermonFrom(body) {
  const row = {
    title: cleanText(body.title),
    speaker: cleanText(body.speaker),
    description: optionalText(body.description),
    video_url: optionalLink(body.video_url),
    thumbnail_url: optionalLink(body.thumbnail_url),
    sermon_date: String(body.sermon_date || ''),
  };
  const errors = collect([
    ['title', within(row.title, 1, 200), 'Enter a title of 200 characters or fewer.'],
    ['speaker', within(row.speaker, 1, 120), 'Enter the speaker, in 120 characters or fewer.'],
    ['description', within(row.description, 0, 5000), 'The description must be 5000 characters or fewer.'],
    ['video_url', row.video_url === null || (within(row.video_url, 1, 500) && isHttpUrl(row.video_url)), 'The video link must start with http:// or https://.'],
    ['thumbnail_url', row.thumbnail_url === null || (within(row.thumbnail_url, 1, 500) && isHttpUrl(row.thumbnail_url)), 'The thumbnail must be an uploaded image or a link that starts with http:// or https://.'],
    ['sermon_date', isCalendarDate(row.sermon_date), 'Enter a valid date.'],
  ]);
  return { row, errors };
}

const listSermons = (params) => {
  let q = db.from('sermons').select('*', { count: 'exact' });
  if (params.get('q')) q = q.or(searchAny(['title', 'speaker'], params.get('q')));
  return listPage(q.order('sermon_date', { ascending: false }).order('id', { ascending: false }), params, 'Sermons');
};

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
function eventFrom(body) {
  const row = {
    title: cleanText(body.title),
    description: optionalText(body.description),
    event_date: String(body.event_date || ''),
    event_time: optionalText(body.event_time),
    location: optionalText(body.location),
    category: body.category,
  };
  const errors = collect([
    ['title', within(row.title, 1, 255), 'Enter a title of 255 characters or fewer.'],
    ['description', within(row.description, 0, 5000), 'The description must be 5000 characters or fewer.'],
    ['event_date', isCalendarDate(row.event_date), 'Enter a valid date.'],
    ['event_time', within(row.event_time, 0, 50), 'The time must be 50 characters or fewer.'],
    ['location', within(row.location, 0, 255), 'The location must be 255 characters or fewer.'],
    ['category', EVENT_CATEGORIES.includes(row.category), 'Choose a type of event.'],
  ]);
  return { row, errors };
}

function listEvents(params) {
  const when = params.get('when') || 'upcoming';
  if (!['upcoming', 'past', 'all'].includes(when)) return invalid([{ field: 'when', message: 'Invalid filter.' }]);
  let q = db.from('events').select('*', { count: 'exact' });
  if (when === 'upcoming') q = q.gte('event_date', today());
  if (when === 'past') q = q.lt('event_date', today());
  if (params.get('q')) q = q.ilike('title', likePattern(params.get('q')));
  const ascending = when === 'upcoming';
  return listPage(q.order('event_date', { ascending }).order('id', { ascending }), params, 'Events');
}

// ---------------------------------------------------------------------------
// Ministries
// ---------------------------------------------------------------------------
/** "Men's Ministry (PEMEM)" becomes "mens-ministry-pemem". */
function slugify(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 150);
}

function ministryFrom(body) {
  const order = isBlank(body.display_order) ? 0 : Number(body.display_order);
  const row = {
    name: cleanText(body.name),
    slug: isBlank(body.slug) ? '' : cleanText(body.slug),
    description: optionalText(body.description),
    meeting_time: optionalText(body.meeting_time),
    display_order: order,
    icon_url: optionalLink(body.icon_url),
  };
  const errors = collect([
    ['name', within(row.name, 1, 150), 'Enter a name of 150 characters or fewer.'],
    ['slug', row.slug === '' || (row.slug.length <= 150 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(row.slug)),
      'The slug may only have lowercase letters, numbers and single hyphens, for example "youth-ministry".'],
    ['description', within(row.description, 0, 5000), 'The description must be 5000 characters or fewer.'],
    ['meeting_time', within(row.meeting_time, 0, 150), 'The meeting time must be 150 characters or fewer.'],
    ['display_order', Number.isInteger(order) && order >= 0 && order <= 9999, 'Enter a whole number from 0 to 9999.'],
    ['icon_url', row.icon_url === null || (within(row.icon_url, 1, 500) && isHttpUrl(row.icon_url)), 'The icon must be an uploaded image or a link that starts with http:// or https://.'],
  ]);
  return { row, errors };
}

/** True when another ministry (not exceptId) already has this value in this column, ignoring case for names. */
async function ministryTaken(column, value, exceptId) {
  let q = db.from('ministries').select('id').neq('id', exceptId || 0).limit(1);
  q = column === 'name' ? q.ilike('name', String(value).replace(/[\\%_]/g, (c) => `\\${c}`)) : q.eq(column, value);
  const { data, error } = await q;
  if (error) throw error;
  return data.length > 0;
}

/** Checks the name is free and settles the slug, as ministriesController.prepareMinistry did. */
async function prepareMinistry(row, exceptId) {
  if (await ministryTaken('name', row.name, exceptId)) return { errors: [{ field: 'name', message: 'Another ministry already has this name.' }] };
  if (row.slug) {
    if (await ministryTaken('slug', row.slug, exceptId)) return { errors: [{ field: 'slug', message: 'Another ministry already uses this slug.' }] };
    return { row };
  }
  const base = slugify(row.name) || 'ministry';
  let slug = base;
  // eslint-disable-next-line no-await-in-loop
  for (let n = 2; await ministryTaken('slug', slug, exceptId); n += 1) slug = `${base}-${n}`;
  return { row: { ...row, slug } };
}

const listMinistries = (params) => {
  let q = db.from('ministries').select('*, leadership(count)', { count: 'exact' });
  if (params.get('q')) q = q.ilike('name', likePattern(params.get('q')));
  q = q.order('display_order', { ascending: true }).order('name', { ascending: true }).order('id', { ascending: true });
  return listPage(q, params, 'Ministries', ({ leadership, ...row }) => ({
    ...row,
    leader_count: leadership && leadership[0] ? leadership[0].count : 0,
  }));
};

async function deleteMinistry(id) {
  const { count, error, status } = await db.from('leadership').select('id', { count: 'exact', head: true }).eq('ministry_id', id);
  if (error) return fromError(error, status);
  if (count > 0) {
    const one = count === 1;
    return fail(409, `This ministry still has ${count} ${one ? 'leader' : 'leaders'}. Reassign or delete ${one ? 'that leader' : 'those leaders'} on the Leadership page first.`);
  }
  return removeRow('ministries', id, 'Ministry not found.', 'Ministry deleted successfully.');
}

// ---------------------------------------------------------------------------
// Leadership
// ---------------------------------------------------------------------------
async function leaderFrom(body) {
  const order = isBlank(body.display_order) ? 0 : Number(body.display_order);
  const row = {
    name: cleanText(body.name),
    role: body.role,
    ministry_id: null,
    photo_url: optionalLink(body.photo_url),
    bio: optionalText(body.bio),
    display_order: order,
  };
  const errors = collect([
    ['name', within(row.name, 1, 150), 'Enter a name of 150 characters or fewer.'],
    ['role', LEADER_ROLES.includes(row.role), 'Choose a role.'],
    ['photo_url', row.photo_url === null || (within(row.photo_url, 1, 500) && isHttpUrl(row.photo_url)), 'The photo must be an uploaded image or a link that starts with http:// or https://.'],
    ['bio', within(row.bio, 0, 5000), 'The bio must be 5000 characters or fewer.'],
    ['display_order', Number.isInteger(order) && order >= 0 && order <= 9999, 'The order must be a whole number from 0 to 9999.'],
  ]);
  // A ministry is needed only for a ministry leader, and it must be a real one.
  if (row.role === 'ministry_leader') {
    const id = Number(body.ministry_id);
    if (!Number.isInteger(id) || id < 1) {
      errors.push({ field: 'ministry_id', message: 'Choose the ministry this person leads.' });
    } else {
      const { data, error } = await db.from('ministries').select('id').eq('id', id).maybeSingle();
      if (error) throw error;
      if (!data) errors.push({ field: 'ministry_id', message: 'That ministry no longer exists. Choose another.' });
      row.ministry_id = id;
    }
  }
  return { row, errors };
}

const LEADER_COLUMNS = 'id, name, role, ministry_id, photo_url, bio, display_order, ministries(name)';
const leaderRow = ({ ministries, ...row }) => ({ ...row, ministry_name: ministries ? ministries.name : null });

function listLeadership(params) {
  const role = params.get('role');
  if (role && !LEADER_ROLES.includes(role)) return invalid([{ field: 'role', message: 'Invalid role.' }]);
  let q = db.from('leadership').select(LEADER_COLUMNS, { count: 'exact' });
  if (role) q = q.eq('role', role);
  if (params.get('q')) q = q.ilike('name', likePattern(params.get('q')));
  q = q.order('display_order', { ascending: true }).order('name', { ascending: true }).order('id', { ascending: true });
  return listPage(q, params, 'Leadership', leaderRow);
}

// ---------------------------------------------------------------------------
// Content saves: one function for sermons, events, ministries and leadership
// ---------------------------------------------------------------------------
const CONTENT = {
  sermons: { build: async (body) => sermonFrom(body), noun: 'Sermon', missing: 'Sermon not found.' },
  events: { build: async (body) => eventFrom(body), noun: 'Event', missing: 'Event not found.' },
  ministries: {
    build: async (body, id) => {
      const built = ministryFrom(body);
      if (built.errors.length) return built;
      const prepared = await prepareMinistry(built.row, id);
      return prepared.errors ? { row: built.row, errors: prepared.errors } : { row: prepared.row, errors: [] };
    },
    noun: 'Ministry',
    missing: 'Ministry not found.',
  },
  leadership: {
    build: leaderFrom,
    noun: 'Leader',
    missing: 'Leader not found.',
    columns: LEADER_COLUMNS,
    mapRow: leaderRow,
  },
};

async function saveContent(table, body, id) {
  const spec = CONTENT[table];
  if (!body || typeof body !== 'object') return invalid([]);
  let built;
  try {
    built = await spec.build(body, id);
  } catch (error) {
    return fromError(error, error.status);
  }
  if (built.errors.length) return invalid(built.errors);

  const columns = spec.columns || '*';
  const query = id
    ? db.from(table).update(built.row).eq('id', id).select(columns)
    : db.from(table).insert(built.row).select(columns);
  const { data, error, status } = await query.maybeSingle();
  if (error) {
    if (error.code === '23505' && table === 'ministries') return invalid([{ field: 'slug', message: 'Another ministry already uses this slug.' }]);
    return fromError(error, status);
  }
  if (!data) return notFound(spec.missing);
  const mapRow = spec.mapRow || ((row) => row);
  return ok(mapRow(data), `${spec.noun} ${id ? 'updated' : 'created'} successfully.`, id ? 200 : 201);
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------
function listMessages(params) {
  const statusFilter = params.get('status');
  if (statusFilter && !MESSAGE_STATUSES.includes(statusFilter)) return invalid([{ field: 'status', message: 'Invalid status.' }]);
  let q = db.from('contact_messages').select('id, name, email, message, status, created_at', { count: 'exact' });
  if (statusFilter) q = q.eq('status', statusFilter);
  if (params.get('q')) q = q.or(searchAny(['name', 'email', 'message'], params.get('q')));
  q = q.order('created_at', { ascending: false }).order('id', { ascending: false });
  return listPage(q, params, 'Messages', (row) => ({
    id: row.id, name: row.name, email: row.email, preview: preview(row.message), status: row.status, created_at: row.created_at,
  }));
}

/** A private request is listed without its name or text, and is never found by a search. */
function listPrayerRequests(params) {
  const statusFilter = params.get('status');
  if (statusFilter && !PRAYER_STATUSES.includes(statusFilter)) return invalid([{ field: 'status', message: 'Invalid status.' }]);
  let q = db.from('prayer_requests').select('id, name, request_text, is_private, status, created_at', { count: 'exact' });
  if (statusFilter) q = q.eq('status', statusFilter);
  if (params.get('q')) q = q.eq('is_private', false).or(searchAny(['name', 'request_text'], params.get('q')));
  q = q.order('created_at', { ascending: false }).order('id', { ascending: false });
  return listPage(q, params, 'Prayer requests', (row) => ({
    id: row.id,
    name: row.is_private ? null : row.name,
    preview: row.is_private ? null : preview(row.request_text),
    is_private: row.is_private,
    status: row.status,
    created_at: row.created_at,
  }));
}

async function setStatus(table, id, body, statuses, wrongStatus, missing) {
  const wanted = body && body.status;
  if (!statuses.includes(wanted)) return invalid([{ field: 'status', message: wrongStatus }]);
  const { data, error, status } = await db.from(table).update({ status: wanted }).eq('id', id).select().maybeSingle();
  if (error) return fromError(error, status);
  if (!data) return notFound(missing);
  return ok(data, 'Status saved.');
}

function listSubscribers(params) {
  let q = db.from('newsletter_subscribers').select('id, email, subscribed_at', { count: 'exact' });
  if (params.get('q')) q = q.ilike('email', likePattern(params.get('q')));
  q = q.order('subscribed_at', { ascending: false }).order('id', { ascending: false });
  return listPage(q, params, 'Subscribers');
}

// ---------------------------------------------------------------------------
// Settings, the same rules as server/controllers/siteSettingsController.js
// ---------------------------------------------------------------------------
const PHONE = /^[0-9+()\-.\s]*$/;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const isSiteLink = (value) => !/[\s<>"'`]/.test(value) && (isHttpUrl(value) || /^\/(?!\/)/.test(value));
const LINK = 'The link must start with http:// or https://.';

const SETTINGS = {
  church_address: { max: 500 },
  church_district: { max: 100 },
  church_area: { max: 100 },
  phone_number: { max: 50, check: (v) => PHONE.test(v), message: 'Use only numbers, spaces and + ( ) - in the phone number.' },
  helpline_number: { max: 50, check: (v) => PHONE.test(v), message: 'Use only numbers, spaces and + ( ) - in the helpline number.' },
  email: { max: 254, check: (v) => EMAIL.test(v), message: 'Enter an email address such as office@example.org.' },
  service_times: { max: 2000 },
  welcome_message: { max: 2000 },
  mission_statement: { max: 2000 },
  vision_statement: { max: 2000 },
  church_history: { max: 5000 },
  youtube_channel_url: { max: 500, check: isHttpUrl, message: LINK },
  youtube_live_video_id: { max: 11, check: (v) => /^[A-Za-z0-9_-]{11}$/.test(v), message: 'A YouTube video ID is exactly 11 letters, numbers, - or _.' },
  facebook_live_url: { max: 500, check: isHttpUrl, message: LINK },
  preferred_default_platform: { max: 20, check: (v) => ['youtube', 'facebook'].includes(v), message: 'Choose YouTube or Facebook.' },
  live_status_override: { max: 20, check: (v) => ['live', 'offline'].includes(v), message: 'Choose one of the live status options.' },
  next_service_title: { max: 150 },
  next_service_date: { max: 10, check: isCalendarDate, message: 'Enter a valid date.' },
  next_service_time: { max: 50 },
  previous_broadcast_url: { max: 500, check: isHttpUrl, message: LINK },
  announcement_enabled: { max: 1, check: (v) => v === '0' || v === '1', message: 'The announcement is either on or off.' },
  announcement_text: { max: 200 },
  announcement_link: { max: 500, check: isSiteLink, message: 'The link must start with https://, http://, or / for a page on this site.' },
  photo_home_hero: { max: 500, check: isHttpUrl, message: 'The photo must be an uploaded image.' },
  photo_home_congregation: { max: 500, check: isHttpUrl, message: 'The photo must be an uploaded image.' },
  photo_home_sermon: { max: 500, check: isHttpUrl, message: 'The photo must be an uploaded image.' },
  photo_church_building: { max: 500, check: isHttpUrl, message: 'The photo must be an uploaded image.' },
  photo_share: { max: 500, check: isHttpUrl, message: 'The photo must be an uploaded image.' },
  featured_verse_text: { max: 600 },
  featured_verse_ref: { max: 100 },
  // One Bible reference per line (verseList.js); the feeds function picks one a day.
  daily_verses: {
    max: 16000,
    check: (v) => { const items = readList(v); return items.length <= MAX_LINES && items.every((item) => item.reference); },
    message: 'Every line must be a Bible reference such as John 4:23-24, with the full name of the book and at most 10 verses.',
  },
};

async function adminSettings() {
  const { data, error, status } = await db.from('site_settings').select('setting_key, setting_value').in('setting_key', Object.keys(SETTINGS));
  if (error) return fromError(error, status);
  const values = {};
  data.forEach((row) => { values[row.setting_key] = row.setting_value === null ? '' : row.setting_value; });
  const limits = {};
  Object.entries(SETTINGS).forEach(([key, rule]) => { limits[key] = rule.max; });
  return ok({ values, limits }, 'Settings fetched successfully.');
}

async function saveSettings(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid([{ field: '', message: 'Send the settings as an object of keys and values.' }]);
  const keys = Object.keys(body);
  const unknown = keys.filter((key) => !Object.prototype.hasOwnProperty.call(SETTINGS, key));
  if (unknown.length) return invalid([{ field: '', message: `These are not settings that can be changed: ${unknown.slice(0, 5).join(', ')}.` }]);
  if (keys.length === 0) return invalid([{ field: '', message: 'There are no changes to save.' }]);

  const errors = [];
  keys.forEach((key) => {
    const rule = SETTINGS[key];
    const value = body[key];
    if (typeof value !== 'string') errors.push({ field: key, message: 'This value must be text.' });
    else if (value.length > rule.max) errors.push({ field: key, message: `Use ${rule.max} characters or fewer.` });
    else if (rule.check && value !== '' && !rule.check(value)) errors.push({ field: key, message: rule.message });
  });
  if (errors.length) return invalid(errors);

  // Every key must already have its row; a missing one means a migration was not run.
  const { data: existing, error: readError, status: readStatus } = await db.from('site_settings').select('setting_key').in('setting_key', keys);
  if (readError) return fromError(readError, readStatus);
  const have = new Set(existing.map((row) => row.setting_key));
  const missing = keys.filter((key) => !have.has(key));
  if (missing.length) {
    return invalid(missing.map((key) => ({ field: key, message: 'This setting is not in the database yet. Run the database migrations, then try again.' })));
  }

  // One statement, so either every change is saved or none is.
  const rows = keys.map((key) => ({ setting_key: key, setting_value: body[key] }));
  const { error, status } = await db.from('site_settings').upsert(rows, { onConflict: 'setting_key' });
  if (error) return fromError(error, status);
  const fresh = await adminSettings();
  return fresh.ok ? ok(fresh.data, 'Settings saved.') : fresh;
}

// ---------------------------------------------------------------------------
// Images, in the public "media" storage bucket
// ---------------------------------------------------------------------------
/** 'jpg', 'png' or 'webp' from the file's first bytes, or null: a renamed text file is refused. */
async function detectImageType(file) {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = (from, to) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return 'png';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  return null;
}

const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const publicUrl = (name) => db.storage.from(MEDIA_BUCKET).getPublicUrl(name).data.publicUrl;

function randomName(extension) {
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  return `${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}.${extension}`;
}

async function uploadImage(formData) {
  const file = formData instanceof FormData ? formData.get('image') : null;
  if (!(file instanceof Blob)) return invalid([{ field: 'image', message: 'Choose an image to upload.' }]);
  if (file.size > MAX_UPLOAD_BYTES) return invalid([{ field: 'image', message: 'The image must be 5 MB or smaller.' }]);
  const type = await detectImageType(file);
  if (!type) return invalid([{ field: 'image', message: 'Upload a JPG, PNG or WebP image.' }]);

  const name = randomName(type);
  const { error } = await db.storage.from(MEDIA_BUCKET).upload(name, file, { contentType: CONTENT_TYPES[type], upsert: false, cacheControl: '31536000' });
  if (error) return fromError(error, Number(error.statusCode) || 0);
  return ok({ url: publicUrl(name) }, 'Image uploaded.', 201);
}

/** Every place an uploaded image is used, as { url, usedBy }. */
async function findAllUses() {
  const [leaders, sermons, ministries, settings] = await Promise.all([
    db.from('leadership').select('name, photo_url').not('photo_url', 'is', null),
    db.from('sermons').select('title, thumbnail_url').not('thumbnail_url', 'is', null),
    db.from('ministries').select('name, icon_url').not('icon_url', 'is', null),
    db.from('site_settings').select('setting_key, setting_value').ilike('setting_value', '%/storage/v1/object/public/media/%'),
  ]);
  const failed = [leaders, sermons, ministries, settings].find((result) => result.error);
  if (failed) throw failed.error;
  return [
    ...leaders.data.map((row) => ({ url: row.photo_url, usedBy: `Leader photo: ${row.name}` })),
    ...sermons.data.map((row) => ({ url: row.thumbnail_url, usedBy: `Sermon thumbnail: ${row.title}` })),
    ...ministries.data.map((row) => ({ url: row.icon_url, usedBy: `Ministry icon: ${row.name}` })),
    ...settings.data.map((row) => ({ url: row.setting_value, usedBy: `Setting: ${row.setting_key}` })),
  ];
}

const usesOf = (filename, uses) => uses.filter((use) => String(use.url).includes(`/${filename}`)).map((use) => use.usedBy);

/** "2026-12-01 14:05" in the browser's local time. */
function localStamp(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ');
}

async function listMedia(params) {
  const { data, error } = await db.storage.from(MEDIA_BUCKET).list('', { limit: 1000, sortBy: { column: 'created_at', order: 'desc' } });
  if (error) return fromError(error, Number(error.statusCode) || 0);
  let uses;
  try {
    uses = await findAllUses();
  } catch (err) {
    return fromError(err, err.status);
  }
  const q = String(params.get('q') || '').toLowerCase();
  const matching = data.filter((file) => UPLOAD_NAME_PATTERN.test(file.name) && (!q || file.name.includes(q)));

  const limit = Number(params.get('limit')) || 24;
  const totalPages = Math.max(1, Math.ceil(matching.length / limit));
  const page = Math.min(Number(params.get('page')) || 1, totalPages);
  const items = matching.slice((page - 1) * limit, page * limit).map((file) => ({
    filename: file.name,
    url: publicUrl(file.name),
    size: file.metadata ? file.metadata.size : 0,
    uploaded_at: localStamp(file.created_at),
    used_by: usesOf(file.name, uses),
  }));
  return ok({ items, pagination: { page, limit, total: matching.length, totalPages } }, 'Images fetched successfully.');
}

async function deleteMedia(filename) {
  if (!UPLOAD_NAME_PATTERN.test(filename)) return invalid([{ field: 'filename', message: 'That is not the name of an uploaded image.' }]);
  let usedBy;
  try {
    usedBy = usesOf(filename, await findAllUses());
  } catch (err) {
    return fromError(err, err.status);
  }
  if (usedBy.length) return fail(409, `This image is in use and was not deleted. Remove it from these first: ${usedBy.join('; ')}.`);
  const { data, error } = await db.storage.from(MEDIA_BUCKET).remove([filename]);
  if (error) return fromError(error, Number(error.statusCode) || 0);
  if (!data || data.length === 0) return notFound('Image not found.');
  return ok(null, 'Image deleted.');
}

// ---------------------------------------------------------------------------
// Dashboard and status
// ---------------------------------------------------------------------------
async function getStats() {
  const countOf = (table, apply = (q) => q) => apply(db.from(table).select('id', { count: 'exact', head: true }));
  const results = await Promise.all([
    countOf('sermons'),
    countOf('events', (q) => q.gte('event_date', today())),
    countOf('contact_messages', (q) => q.eq('status', 'new')),
    countOf('prayer_requests', (q) => q.eq('status', 'new')),
    countOf('newsletter_subscribers'),
    db.from('contact_messages').select('id, name, message, created_at').eq('status', 'new')
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(5),
    db.from('events').select('id, title, event_date, event_time, location').gte('event_date', today())
      .order('event_date', { ascending: true }).order('id', { ascending: true }).limit(3),
  ]);
  const failed = results.find((result) => result.error);
  if (failed) return fromError(failed.error, failed.status);
  const [sermons, upcomingEvents, newMessages, newPrayerRequests, subscribers, messages, events] = results;
  return ok({
    sermons: sermons.count || 0,
    upcomingEvents: upcomingEvents.count || 0,
    newMessages: newMessages.count || 0,
    newPrayerRequests: newPrayerRequests.count || 0,
    subscribers: subscribers.count || 0,
    recentMessages: messages.data.map((row) => ({ id: row.id, name: row.name, preview: String(row.message || '').slice(0, 140), created_at: row.created_at })),
    nextEvents: events.data,
  }, 'Counts fetched successfully.');
}

// ---------------------------------------------------------------------------
// Backups: answered by the "backups" Edge Function (supabase/functions/backups)
// ---------------------------------------------------------------------------
const FUNCTIONS = `${window.RTWC_SUPABASE.url}/functions/v1`;

/** Calls the backups function with the admin's session and answers in the usual shape. */
async function backupsCall(method, subpath, body) {
  const { data: sessionData } = await db.auth.getSession();
  const session = sessionData && sessionData.session;
  if (!session) {
    auth.endSession('expired');
    return fail(401, SESSION_EXPIRED);
  }
  let response;
  try {
    response = await fetch(`${FUNCTIONS}/backups${subpath}`, {
      method,
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        apikey: window.RTWC_SUPABASE.anonKey,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    return fail(0, UNREACHABLE);
  }
  const payload = await response.json().catch(() => null);
  if (response.status === 401) {
    auth.endSession('expired');
    return fail(401, SESSION_EXPIRED);
  }
  const succeeded = response.ok && Boolean(payload) && payload.success !== false;
  return {
    ok: succeeded,
    status: response.status,
    data: succeeded ? payload.data : null,
    message: (payload && typeof payload.message === 'string' && payload.message) || (succeeded ? '' : FAILED),
    errors: !succeeded && payload && payload.data && Array.isArray(payload.data.errors) ? payload.data.errors : [],
  };
}

/**
 * A file to restore from goes straight from the browser into the private
 * "backups" bucket (restore-uploads/), then the function opens a restore session for it.
 */
async function uploadRestoreFile(formData) {
  const file = formData instanceof FormData ? formData.get('backup') : null;
  if (!(file instanceof Blob)) return invalid([{ field: 'backup', message: 'Choose a backup file. Its name ends in .rtwcbackup.' }]);
  if (file.size > 50 * 1024 * 1024) return invalid([{ field: 'backup', message: 'The file is larger than 50 MB, so it cannot be a backup of this website.' }]);
  const path = `restore-uploads/${randomName('rtwcbackup')}`;
  const { error } = await db.storage.from('backups').upload(path, file, { contentType: 'application/octet-stream', upsert: false });
  if (error) return fromError(error, Number(error.statusCode) || 0);
  return backupsCall('POST', '/restore/upload', { path });
}

async function getStatus() {
  // The "Database" panel: one small read shows Supabase answers for this admin.
  const [summary, check] = await Promise.all([
    backupsCall('GET', '/summary'),
    db.from('site_settings').select('setting_key', { count: 'exact', head: true }),
  ]);
  return ok({
    redis: check.error
      ? { status: 'needs_attention', label: 'Needs attention', message: 'The website could not read its data from Supabase just now. Reload the page; if this stays, check the Supabase project is not paused.' }
      : { status: 'ok', label: 'OK', message: "The website's data, sign-in, forms and backups are in Supabase, and it answered just now." },
    backups: summary.ok
      ? { status: summary.data.status, label: summary.data.label, message: summary.data.message }
      : { status: 'needs_attention', label: 'Needs attention', message: summary.message },
  });
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------
const WRONG_LOGIN = 'The email address or password is wrong.';

async function logIn(body) {
  const { data, error } = await db.auth.signInWithPassword({ email: body.email, password: body.password });
  if (error) {
    if (error.status === 0 || /fetch/i.test(error.message || '')) return fail(0, UNREACHABLE);
    if (error.status === 429) return fail(429, 'Too many attempts. Wait a few minutes, then try again.');
    return fail(401, WRONG_LOGIN);
  }
  return confirmAdmin(data.user, data.session);
}

/** Signed in, but only people listed in public.admins may use the admin. Anyone else is signed out again. */
async function confirmAdmin(user, session) {
  const { data: admin, error: adminError } = await db.from('admins').select('name').eq('user_id', user.id).maybeSingle();
  if (adminError || !admin) {
    auth.markSigningOut();
    await db.auth.signOut({ scope: 'local' });
    if (adminError) return fail(500, FAILED);
    return fail(403, 'This account is not an admin of this website.');
  }
  return ok({ token: session.access_token, admin: { name: admin.name, email: user.email } }, 'Logged in.');
}

// ---------------------------------------------------------------------------
// Sign in with Google (Supabase Auth). Sign-in only: new accounts are
// refused by Supabase while "Allow new users to sign up" is off, and an account
// that is not in public.admins is signed out again by confirmAdmin().
// ---------------------------------------------------------------------------
export const OAUTH_PROVIDERS = ['google'];

/** The providers switched on in Supabase (Authentication > Sign In / Providers), or [] when that cannot be read. */
export async function enabledProviders() {
  try {
    const response = await fetch(`${window.RTWC_SUPABASE.url}/auth/v1/settings`, {
      headers: { apikey: window.RTWC_SUPABASE.anonKey },
      cache: 'no-store',
    });
    if (!response.ok) return [];
    const settings = await response.json();
    const external = (settings && settings.external) || {};
    return OAUTH_PROVIDERS.filter((provider) => external[provider] === true);
  } catch {
    return [];
  }
}

/** Sends the browser to Google. It comes back to the login page. */
export async function startOAuth(provider) {
  if (!OAUTH_PROVIDERS.includes(provider)) return fail(400, FAILED);
  const { error } = await db.auth.signInWithOAuth({
    provider,
    options: { redirectTo: `${window.location.origin}/admin/login.html` },
  });
  return error ? fail(error.status || 0, UNREACHABLE) : ok(null, 'Opening the sign-in page.');
}

/**
 * Finishes a Google sign-in when the login page is opened on the way
 * back. Resolves to null when this page load is not a return from one.
 */
export async function finishOAuth() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const query = new URLSearchParams(window.location.search);
  const providerError = query.get('error') || params.get('error');
  const returning = providerError || query.get('code');
  if (!returning) return null;

  if (providerError) {
    const description = `${query.get('error_description') || params.get('error_description') || ''}`;
    window.history.replaceState(null, '', window.location.pathname);
    if (/sign ?ups? not allowed|signups not allowed|user not found/i.test(description)) {
      return fail(403, 'This account is not an admin of this website.');
    }
    if (providerError === 'access_denied') return fail(400, 'The sign-in was cancelled.');
    return fail(401, 'The sign-in could not be completed. Try again, or log in with your email and password.');
  }

  // The library swaps the one-time code for a session while it starts up;
  // getSession waits for that. The code is then taken out of the address bar.
  // It is useless to anyone else: it works once, and only with this tab's secret.
  const { data, error } = await db.auth.getSession();
  window.history.replaceState(null, '', window.location.pathname);
  if (error || !data.session) return fail(401, 'The sign-in could not be completed. Try again, or log in with your email and password.');
  return confirmAdmin(data.session.user, data.session);
}

async function me() {
  const { data: userData, error } = await db.auth.getUser();
  if (error || !userData.user) return fromError(error || { message: 'jwt' }, 401);
  const { data: admin, error: adminError, status } = await db.from('admins').select('name').eq('user_id', userData.user.id).maybeSingle();
  if (adminError) return fromError(adminError, status);
  if (!admin) return fail(403, NO_PERMISSION);
  return ok({ name: admin.name, email: userData.user.email });
}

async function changePassword(body) {
  const current = String((body && body.current_password) || '');
  const next = String((body && body.new_password) || '');
  if (next.length < 12) return invalid([{ field: 'new_password', message: 'Use at least 12 characters.' }]);
  if (next === current) return invalid([{ field: 'new_password', message: 'The new password must be different from the current one.' }]);

  const { data: userData, error: userError } = await db.auth.getUser();
  if (userError || !userData.user) return fromError(userError || { message: 'jwt' }, 401);
  // Supabase does not ask for the current password, so it is checked here by signing in with it.
  const check = await db.auth.signInWithPassword({ email: userData.user.email, password: current });
  if (check.error) return invalid([{ field: 'current_password', message: 'The current password is wrong.' }]);

  const { error } = await db.auth.updateUser({ password: next });
  if (error) {
    if (/weak|pwned|leaked/i.test(error.message || '')) return invalid([{ field: 'new_password', message: 'Choose a password that is harder to guess.' }]);
    return fail(error.status || 500, FAILED);
  }
  // Other browsers signed in as this admin are signed out; this one keeps its session.
  await db.auth.signOut({ scope: 'others' });
  const { data: sessionData } = await db.auth.getSession();
  return ok({ token: sessionData.session ? sessionData.session.access_token : null }, 'Password changed.');
}

async function logOut() {
  auth.markSigningOut();
  await db.auth.signOut({ scope: 'local' });
  return ok(null, 'Logged out.');
}

// ---------------------------------------------------------------------------
// Routes: [method, pattern, handler(match, body, params)]
// ---------------------------------------------------------------------------
const ID = '(\\d+)';
const toId = (text) => Number(text);

const ROUTES = [
  ['POST', /^\/auth\/login$/, (m, body) => logIn(body || {})],
  ['GET', /^\/auth\/me$/, () => me()],
  ['PUT', /^\/auth\/password$/, (m, body) => changePassword(body)],
  ['POST', /^\/auth\/logout$/, () => logOut()],

  ['GET', /^\/admin\/stats$/, () => getStats()],
  ['GET', /^\/admin\/status$/, () => getStatus()],

  ['GET', /^\/admin\/sermons$/, (m, b, p) => listSermons(p)],
  ['POST', /^\/admin\/sermons$/, (m, body) => saveContent('sermons', body)],
  ['PUT', new RegExp(`^/admin/sermons/${ID}$`), (m, body) => saveContent('sermons', body, toId(m[1]))],
  ['DELETE', new RegExp(`^/admin/sermons/${ID}$`), (m) => removeRow('sermons', toId(m[1]), 'Sermon not found.', 'Sermon deleted successfully.')],

  ['GET', /^\/admin\/events$/, (m, b, p) => listEvents(p)],
  ['POST', /^\/admin\/events$/, (m, body) => saveContent('events', body)],
  ['PUT', new RegExp(`^/admin/events/${ID}$`), (m, body) => saveContent('events', body, toId(m[1]))],
  ['DELETE', new RegExp(`^/admin/events/${ID}$`), (m) => removeRow('events', toId(m[1]), 'Event not found.', 'Event deleted successfully.')],

  ['GET', /^\/admin\/ministries$/, (m, b, p) => listMinistries(p)],
  ['POST', /^\/admin\/ministries$/, (m, body) => saveContent('ministries', body)],
  ['PUT', new RegExp(`^/admin/ministries/${ID}$`), (m, body) => saveContent('ministries', body, toId(m[1]))],
  ['DELETE', new RegExp(`^/admin/ministries/${ID}$`), (m) => deleteMinistry(toId(m[1]))],

  ['GET', /^\/admin\/leadership$/, (m, b, p) => listLeadership(p)],
  ['POST', /^\/admin\/leadership$/, (m, body) => saveContent('leadership', body)],
  ['PUT', new RegExp(`^/admin/leadership/${ID}$`), (m, body) => saveContent('leadership', body, toId(m[1]))],
  ['DELETE', new RegExp(`^/admin/leadership/${ID}$`), (m) => removeRow('leadership', toId(m[1]), 'Leader not found.', 'Leader deleted successfully.')],

  ['POST', /^\/admin\/upload$/, (m, body) => uploadImage(body)],
  ['GET', /^\/admin\/media$/, (m, b, p) => listMedia(p)],
  ['DELETE', /^\/admin\/media\/([^/]+)$/, (m) => deleteMedia(decodeURIComponent(m[1]))],

  ['GET', /^\/admin\/contact$/, (m, b, p) => listMessages(p)],
  ['GET', new RegExp(`^/admin/contact/${ID}$`), (m) => single(db.from('contact_messages').select('*').eq('id', toId(m[1])), 'That message was not found. It may have been deleted.')],
  ['PATCH', new RegExp(`^/admin/contact/${ID}/status$`), (m, body) => setStatus('contact_messages', toId(m[1]), body, MESSAGE_STATUSES, 'Choose New, Read or Responded.', 'That message was not found. It may have been deleted.')],
  ['DELETE', new RegExp(`^/admin/contact/${ID}$`), (m) => removeRow('contact_messages', toId(m[1]), 'That message was not found. It may have been deleted.', 'Message deleted.')],

  ['GET', /^\/admin\/prayer-requests$/, (m, b, p) => listPrayerRequests(p)],
  ['GET', new RegExp(`^/admin/prayer-requests/${ID}$`), (m) => single(db.from('prayer_requests').select('*').eq('id', toId(m[1])), 'That prayer request was not found. It may have been deleted.')],
  ['PATCH', new RegExp(`^/admin/prayer-requests/${ID}/status$`), (m, body) => setStatus('prayer_requests', toId(m[1]), body, PRAYER_STATUSES, 'Choose New or Prayed for.', 'That prayer request was not found. It may have been deleted.')],
  ['DELETE', new RegExp(`^/admin/prayer-requests/${ID}$`), (m) => removeRow('prayer_requests', toId(m[1]), 'That prayer request was not found. It may have been deleted.', 'Prayer request deleted.')],

  ['GET', /^\/admin\/newsletter$/, (m, b, p) => listSubscribers(p)],
  ['DELETE', new RegExp(`^/admin/newsletter/${ID}$`), (m) => removeRow('newsletter_subscribers', toId(m[1]), 'That subscriber was not found. They may have been removed already.', 'Subscriber removed.')],

  ['GET', /^\/admin\/settings$/, () => adminSettings()],
  ['PUT', /^\/settings$/, (m, body) => saveSettings(body)],

  ['POST', /^\/admin\/backups\/restore\/upload$/, (m, body) => uploadRestoreFile(body)],
  ['ANY', /^\/admin\/backups(\/.*)?$/, (m, body, params, method) => backupsCall(method, `${m[1] || ''}${params.toString() ? `?${params}` : ''}`, body)],
];

/** Answers one admin request. Never throws. */
export async function handle(method, path, body) {
  const [pathname, search = ''] = path.split('?');
  const params = new URLSearchParams(search);
  const route = ROUTES.find(([verb, pattern]) => (verb === method || verb === 'ANY') && pattern.test(pathname));
  if (!route) return fail(404, 'That admin page is not available.');
  if (!db) return fail(0, UNREACHABLE);
  try {
    return await route[2](pathname.match(route[1]), body, params, method);
  } catch (error) {
    return fromError(error, error && error.status);
  }
}
