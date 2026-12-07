/* The public pages' data, read from Supabase.

   The pages still ask for the paths the Node server answered, such as
   /api/sermons?page=1&limit=1, and get back the same { success, data } shape,
   so the page scripts hardly changed. Reads go straight to Supabase's REST API
   with the public anon key (js/supabase-config.js); the row level security rules
   decide what a visitor may see. The three forms are sent to the "forms" Edge
   Function, which checks, rate-limits and stores them.

   The live stream checks and the Facebook gallery (/api/facebook/... and
   /api/youtube/...) are answered by the "feeds" Edge Function, which also
   serves the events calendar feed (calendarUrl below). */

(() => {
  const config = window.RTWC_SUPABASE;
  const REST = `${config.url}/rest/v1`;
  const FEEDS = `${config.url}/functions/v1/feeds`;
  const HEADERS = { apikey: config.anonKey, Authorization: `Bearer ${config.anonKey}`, Accept: 'application/json' };

  const EVENT_LABELS = {
    convention: 'Convention',
    revival: 'Revival',
    camp_meeting: 'Camp Meeting',
    anniversary: 'Anniversary',
    other: 'Other'
  };
  const SHORT_BIO_LENGTH = 200;

  class HttpError extends Error {
    constructor(path, status) {
      super(`${path} returned HTTP ${status}.`);
      this.status = status;
    }
  }

  /** GET one PostgREST table query. Returns { rows, total } (total only when asked for). */
  async function rest(path, { count = false } = {}) {
    const headers = count ? { ...HEADERS, Prefer: 'count=exact' } : HEADERS;
    const response = await fetch(`${REST}/${path}`, { headers });
    // Asking for a page past the end is an empty page, not an error.
    if (response.status === 416) return { rows: [], total: 0 };
    if (!response.ok) throw new HttpError(path.split('?')[0], response.status);
    const rows = await response.json();
    let total = null;
    if (count) {
      const range = response.headers.get('Content-Range') || '';
      total = Number(range.split('/')[1]) || 0;
    }
    return { rows, total };
  }

  /** "50%" matches "50%" literally in a PostgREST ilike filter. */
  function likeValue(phrase) {
    const pattern = `*${String(phrase).replace(/[\\%_*]/g, char => `\\${char}`)}*`;
    return `"${pattern.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }

  const today = () => new Date().toISOString().slice(0, 10);

  function shortBio(bio) {
    if (!bio) return null;
    const text = String(bio).trim();
    if (text.length <= SHORT_BIO_LENGTH) return text;
    const cut = text.slice(0, SHORT_BIO_LENGTH);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).trim()}…`;
  }

  // ---------------------------------------------------------------------------
  // The public paths, each answering what the Node server's controller answered.
  // ---------------------------------------------------------------------------

  /** Every public setting as one object of key: value. */
  async function settings() {
    const { rows } = await rest('site_settings?select=setting_key,setting_value&is_public=is.true');
    const result = {};
    rows.forEach(row => { result[row.setting_key] = row.setting_value; });
    return result;
  }

  /** ?page, ?limit (10 by default, at most 50), ?q (title or speaker), ?speaker, ?date. Newest first. */
  async function sermons(params) {
    const page = Math.max(1, Number.parseInt(params.get('page'), 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(params.get('limit'), 10) || 10));
    const filters = [];
    if (params.get('speaker')) filters.push(`speaker=eq.${encodeURIComponent(params.get('speaker'))}`);
    if (params.get('date')) filters.push(`sermon_date=eq.${encodeURIComponent(params.get('date'))}`);
    if (params.get('q')) {
      const value = encodeURIComponent(likeValue(params.get('q')));
      filters.push(`or=(title.ilike.${value},speaker.ilike.${value})`);
    }
    const from = (page - 1) * limit;
    const query = [
      'select=id,title,speaker,description,video_url,thumbnail_url,sermon_date,created_at',
      ...filters,
      'order=sermon_date.desc,id.desc',
      `offset=${from}`,
      `limit=${limit}`
    ].join('&');
    const { rows, total } = await rest(`sermons?${query}`, { count: true });
    return { items: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  /** ?upcoming=true|false and ?category=. Soonest first, or most recent first for past events. */
  async function events(params) {
    const filters = [];
    const upcoming = params.get('upcoming');
    if (upcoming === 'true') filters.push(`event_date=gte.${today()}`);
    if (upcoming === 'false') filters.push(`event_date=lt.${today()}`);
    if (params.get('category')) filters.push(`category=eq.${encodeURIComponent(params.get('category'))}`);
    const order = upcoming === 'false' ? 'order=event_date.desc,id.desc' : 'order=event_date.asc,id.asc';
    const query = ['select=id,title,description,event_date,event_time,location,category,created_at', ...filters, order].join('&');
    const { rows } = await rest(`events?${query}`);
    return rows.map(row => ({ ...row, category: EVENT_LABELS[row.category] || row.category }));
  }

  /** Every ministry in website order, each with its ministry leaders. */
  async function ministries() {
    const leaderColumns = 'id,name,role,photo_url,bio,display_order';
    const { rows } = await rest(`ministries?select=id,name,slug,description,meeting_time,icon_url,display_order,created_at,leadership(${leaderColumns})&order=display_order.asc,name.asc,id.asc`);
    return rows.map(({ leadership, ...ministry }) => ({
      ...ministry,
      leaders: (leadership || [])
        .filter(leader => leader.role === 'ministry_leader')
        .sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name) || a.id - b.id)
        .map(leader => ({
          id: leader.id,
          name: leader.name,
          role_label: 'Ministry leader',
          photo_url: leader.photo_url || null,
          bio: shortBio(leader.bio),
          display_order: leader.display_order
        }))
    }));
  }

  /** The leaders in the groups the About page shows. */
  async function leadership() {
    const { rows } = await rest('leadership?select=id,name,role,ministry_id,photo_url,bio,display_order,ministries(name,slug)&order=display_order.asc,id.asc');
    const groups = { pastoralPair: [], executive: [], elders: [], deaconsDeaconesses: [], ministryLeaders: [] };
    const groupOf = {
      pastor: 'pastoralPair',
      pastors_wife: 'pastoralPair',
      presiding_elder: 'executive',
      secretary: 'executive',
      elder: 'elders',
      deacon: 'deaconsDeaconesses',
      deaconess: 'deaconsDeaconesses',
      ministry_leader: 'ministryLeaders'
    };
    rows.forEach(row => {
      const group = groupOf[row.role];
      if (!group) return;
      groups[group].push({
        id: row.id,
        name: row.name,
        role: row.role,
        ministryId: row.ministries ? row.ministry_id : null,
        ministry: row.ministries ? row.ministries.name : null,
        ministrySlug: row.ministries ? row.ministries.slug : null,
        photoUrl: row.photo_url,
        bio: row.bio,
        displayOrder: row.display_order
      });
    });
    return groups;
  }

  const ROUTES = {
    '/api/settings': settings,
    '/api/sermons': sermons,
    '/api/events': events,
    '/api/ministries': ministries,
    '/api/leadership': leadership
  };

  /**
   * /api/facebook/photos?after=x becomes the feeds function's /facebook/photos?after=x,
   * and /api/verse/today its /verse/today (the daily verse).
   */
  const FEED_PATH = /^\/api\/((facebook|youtube|verse)\/[a-z-]+)$/;

  /**
   * GET a public path. Resolves to { success, data, message } like the Node
   * server did, or rejects with an Error whose message names the path and the problem.
   */
  async function get(path) {
    const [pathname, search = ''] = path.split('?');
    const handler = ROUTES[pathname];
    if (handler) return { success: true, data: await handler(new URLSearchParams(search)) };

    const feed = pathname.match(FEED_PATH);
    if (!feed) throw new Error(`${pathname} is not a page this site reads.`);
    const response = await fetch(`${FEEDS}/${feed[1]}${search ? `?${search}` : ''}`, { cache: 'no-store' });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) throw new HttpError(pathname, response.status);
    return payload;
  }

  /** The events calendar feed that calendar apps subscribe to. */
  const calendarUrl = `${FEEDS}/events/calendar.ics`;
  /** One event as a calendar file, for Apple Calendar and Outlook. */
  const eventCalendarUrl = id => `${FEEDS}/events/${encodeURIComponent(id)}.ics`;

  // ---------------------------------------------------------------------------
  // Forms
  // ---------------------------------------------------------------------------
  const FORM_NAMES = {
    '/api/contact': 'contact',
    '/api/prayer-requests': 'prayer',
    '/api/newsletter/subscribe': 'newsletter'
  };

  /**
   * POSTs a form to the "forms" Edge Function and returns the fetch Response, so
   * callers read response.ok, response.status and response.json() as before.
   */
  function send(path, body) {
    const form = FORM_NAMES[path];
    if (!form) return Promise.reject(new Error(`${path} is not a form this site sends.`));
    return fetch(`${config.url}/functions/v1/forms?form=${form}`, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  window.rtwcData = { get, send, calendarUrl, eventCalendarUrl };
})();
