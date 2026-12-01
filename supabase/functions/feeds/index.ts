// =============================================================================
// supabase/functions/feeds: the public read-only feeds the Node server used to
// answer, with the same answers (server/controllers/facebookLiveController.js,
// youtubeLiveController.js, facebookGalleryController.js, utils/ical.js).
//
//   GET /functions/v1/feeds/facebook/live-status
//   GET /functions/v1/feeds/facebook/latest-live
//   GET /functions/v1/feeds/facebook/photos[?after=cursor]
//   GET /functions/v1/feeds/youtube/live-status?videoId=
//   GET /functions/v1/feeds/youtube/latest-live?videoId=
//   GET /functions/v1/feeds/events/calendar.ics
//
// Deployed with verify_jwt off: calendar apps cannot send a key, and everything
// here is public. Answers from Facebook and YouTube are cached in feed_cache, so
// a busy page does not use up their quotas; when they fail, a recent answer is
// served for a while instead.
//
// Secrets (Supabase dashboard > Edge Functions > Secrets):
//   FB_PAGE_ACCESS_TOKEN   a Facebook Page access token for the church page
//   FACEBOOK_PAGE_ID       the page's numeric id (PAGE_ID is also read)
//   YOUTUBE_API_KEY        a YouTube Data API v3 key
// Without them the live checks and gallery say they are unavailable, as before.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';

const GRAPH_BASE = 'https://graph.facebook.com/v20.0';
const YT_BASE = 'https://www.googleapis.com/youtube/v3';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};

function json(body: unknown, status = 200, maxAge = 0): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
    },
  });
}

// ---------------------------------------------------------------------------
// Cache: fresh for ttl seconds; served for staleSeconds more when the source fails.
// ---------------------------------------------------------------------------
async function cached<T>(key: string, ttl: number, staleSeconds: number, load: () => Promise<T>): Promise<T> {
  const { data: row } = await db.from('feed_cache').select('value, fresh_until, stale_until').eq('cache_key', key).maybeSingle();
  const now = Date.now();
  if (row && new Date(row.fresh_until).getTime() > now) return row.value.v as T;
  try {
    const value = await load();
    await db.from('feed_cache').upsert({
      cache_key: key,
      value: { v: value },
      fresh_until: new Date(now + ttl * 1000).toISOString(),
      stale_until: new Date(now + (ttl + staleSeconds) * 1000).toISOString(),
      updated_at: new Date(now).toISOString(),
    });
    return value;
  } catch (error) {
    if (row && new Date(row.stale_until).getTime() > now) return row.value.v as T;
    throw error;
  }
}

/** Removes cache rows nobody can use any more. */
function tidyCache(): void {
  const task = db.from('feed_cache').delete().lt('stale_until', new Date().toISOString());
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime && typeof runtime.waitUntil === 'function') runtime.waitUntil(task);
}

// ---------------------------------------------------------------------------
// Facebook
// ---------------------------------------------------------------------------
async function fetchGraph(path: string, params: Record<string, string>) {
  const token = Deno.env.get('FB_PAGE_ACCESS_TOKEN');
  if (!token) throw new Error('FB_PAGE_ACCESS_TOKEN is not set.');
  const url = new URL(`${GRAPH_BASE}/${path}`);
  url.searchParams.set('access_token', token);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error?.message || `Graph API error ${response.status}`);
  }
  return response.json();
}

function pageId(): string {
  const id = Deno.env.get('FACEBOOK_PAGE_ID') || Deno.env.get('PAGE_ID');
  if (!id) throw new Error('FACEBOOK_PAGE_ID is not set.');
  return id;
}

async function facebookLiveStatus(): Promise<Response> {
  try {
    const data = await cached('fb:live-status', 60, 600, async () => {
      const result = await fetchGraph(`${pageId()}/live_videos`, { fields: 'id,status,title,permalink_url,thumbnail_url,created_time', limit: '10' });
      // deno-lint-ignore no-explicit-any
      const live = (result.data || []).find((video: any) => video.status === 'LIVE') || null;
      return {
        isLive: Boolean(live),
        video: live ? {
          id: live.id,
          title: live.title || 'Live Stream',
          status: live.status,
          permalinkUrl: live.permalink_url,
          thumbnailUrl: live.thumbnail_url,
          createdTime: live.created_time,
        } : null,
        checkedAt: new Date().toISOString(),
      };
    });
    return json({ success: true, message: 'Live status fetched.', data });
  } catch (error) {
    console.warn('Facebook live-status fetch failed.', { message: String(error instanceof Error ? error.message : error) });
    return json({ success: true, message: 'Live status unavailable.', data: { isLive: false, video: null, error: 'Live status is temporarily unavailable.' } });
  }
}

async function facebookLatestLive(): Promise<Response> {
  try {
    const data = await cached('fb:latest-live', 15 * 60, 0, async () => {
      const result = await fetchGraph(`${pageId()}/videos`, { fields: 'id,title,status,permalink_url,thumbnail_url,created_time,length', limit: '5' });
      const latest = (result.data || [])[0];
      return latest ? {
        id: latest.id,
        title: latest.title || 'Recent Broadcast',
        status: latest.status,
        permalinkUrl: latest.permalink_url,
        thumbnailUrl: latest.thumbnail_url,
        createdTime: latest.created_time,
        length: latest.length,
      } : null;
    });
    return json({ success: true, message: 'Latest live fetched.', data });
  } catch (error) {
    console.warn('Facebook latest-live fetch failed.', { message: String(error instanceof Error ? error.message : error) });
    return json({ success: true, message: 'Latest live unavailable.', data: null, error: 'Latest live information is temporarily unavailable.' });
  }
}

async function facebookPhotos(after: string | null): Promise<Response> {
  if (after !== null && (after.length > 200 || !/^[A-Za-z0-9_=-]+$/.test(after))) {
    return json({ success: false, message: 'Some fields need attention. Nothing was saved.', data: { errors: [{ field: 'after', message: 'Invalid value' }] } }, 400);
  }
  try {
    const digest = after
      ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(after))), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
      : 'first';
    const data = await cached(`fb:photos:${digest}`, 15 * 60, 0, async () => {
      const params: Record<string, string> = { fields: 'id,images,alt_text,name,created_time', limit: '12' };
      if (after) params.after = after;
      const result = await fetchGraph(`${pageId()}/photos`, params);
      // deno-lint-ignore no-explicit-any
      const photos = (result.data || []).map((photo: any) => {
        const images = photo.images || [];
        // deno-lint-ignore no-explicit-any
        const largest = images.reduce((best: any, image: any) => (!best || image.width > best.width ? image : best), null);
        return {
          id: photo.id,
          imageUrl: largest ? largest.source : null,
          width: largest ? largest.width : null,
          height: largest ? largest.height : null,
          altText: photo.alt_text || photo.name || 'Photo',
          title: photo.name || 'Photo',
          dateText: photo.created_time ? new Date(photo.created_time).toLocaleDateString('en-US', { year: 'numeric', month: 'long' }) : '',
          createdTime: photo.created_time,
        };
      });
      return { photos, nextCursor: result.paging?.cursors?.after || null, hasMore: Boolean(result.paging?.next) };
    });
    return json({ success: true, message: 'Photos fetched.', data });
  } catch (error) {
    console.warn('Facebook gallery fetch failed.', { message: String(error instanceof Error ? error.message : error) });
    return json({ success: true, message: 'Photos unavailable.', data: { photos: [], nextCursor: null, hasMore: false, error: 'Gallery is temporarily unavailable.' } });
  }
}

// ---------------------------------------------------------------------------
// YouTube
// ---------------------------------------------------------------------------
async function youtubeVideo(videoId: string) {
  const key = Deno.env.get('YOUTUBE_API_KEY');
  if (!key) throw new Error('YOUTUBE_API_KEY is not set.');
  const url = new URL(`${YT_BASE}/videos`);
  url.searchParams.set('key', key);
  url.searchParams.set('part', 'status,snippet');
  url.searchParams.set('id', videoId);
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error?.message || `YouTube API error ${response.status}`);
  }
  const video = ((await response.json()).items || [])[0];
  if (!video) return null;
  const snippet = video.snippet || {};
  return {
    videoId: video.id,
    title: snippet.title || 'YouTube Live Stream',
    channelTitle: snippet.channelTitle || '',
    isLive: snippet.liveBroadcastContent === 'live',
    privacyStatus: (video.status || {}).privacyStatus,
    liveBroadcastContent: snippet.liveBroadcastContent,
    publishedAt: snippet.publishedAt,
  };
}

async function youtubeStatus(kind: 'live-status' | 'latest-live', videoId: string): Promise<Response> {
  if (!videoId) {
    return kind === 'live-status'
      ? json({ success: true, message: 'No video ID configured.', data: { isLive: false, video: null, error: 'No YouTube video ID configured.' } })
      : json({ success: true, message: 'No video ID configured.', data: null, error: 'No YouTube video ID configured to fetch latest.' });
  }
  try {
    const data = VIDEO_ID.test(videoId)
      ? await cached(`yt:${kind}:${videoId}`, 60, 600, () => youtubeVideo(videoId))
      : await youtubeVideo(videoId);
    return json({ success: true, message: kind === 'live-status' ? 'YouTube live status fetched.' : 'YouTube latest live fetched.', data });
  } catch (error) {
    console.warn('YouTube status fetch failed.', { message: String(error instanceof Error ? error.message : error) });
    return kind === 'live-status'
      ? json({ success: true, message: 'YouTube live status unavailable.', data: { isLive: false, video: null, error: 'YouTube live status is temporarily unavailable.' } })
      : json({ success: true, message: 'YouTube latest live unavailable.', data: null, error: 'YouTube latest live information is temporarily unavailable.' });
  }
}

// ---------------------------------------------------------------------------
// Calendar feed (server/utils/ical.js)
// ---------------------------------------------------------------------------
const CATEGORY_LABELS: Record<string, string> = {
  convention: 'Convention', revival: 'Revival', camp_meeting: 'Camp Meeting', anniversary: 'Anniversary', other: 'Other',
};

const escapeICS = (value: unknown) => String(value || '')
  .replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

function fold(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = '';
  let bytes = 0;
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (bytes + size > 75) {
      parts.push(current);
      current = ` ${character}`;
      bytes = 1 + size;
    } else {
      current += character;
      bytes += size;
    }
  }
  parts.push(current);
  return parts.join('\r\n');
}

const pad = (n: number) => String(n).padStart(2, '0');
const icsDate = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const icsDateTime = (d: Date) => `${icsDate(d)}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;

// deno-lint-ignore no-explicit-any
function eventTimes(event: any) {
  const [year, month, day] = String(event.event_date).split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1, day));
  const matches = [...String(event.event_time || '').matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b/gi)];
  if (matches.length === 0) {
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { start, end, allDay: true };
  }
  const minutes = (m: RegExpMatchArray) => ((Number(m[1]) % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(m[2] || 0);
  const startMinutes = minutes(matches[0]);
  start.setUTCHours(Math.floor(startMinutes / 60), startMinutes % 60);
  const end = new Date(start);
  if (matches.length > 1) {
    const endMinutes = minutes(matches[1]);
    end.setUTCHours(Math.floor(endMinutes / 60), endMinutes % 60);
    if (end <= start) end.setUTCDate(end.getUTCDate() + 1);
  } else {
    end.setUTCHours(end.getUTCHours() + 1);
  }
  return { start, end, allDay: false };
}

async function calendarFeed(): Promise<Response> {
  const today = new Date().toISOString().slice(0, 10);
  const { data: events, error } = await db.from('events')
    .select('id, title, description, event_date, event_time, location, category')
    .gte('event_date', today).order('event_date', { ascending: true }).order('id', { ascending: true });
  if (error) {
    console.error('Calendar feed could not read events.', { code: error.code });
    return new Response('The calendar is temporarily unavailable.', { status: 503, headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const stamp = icsDateTime(new Date());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RTWC//Royal Temple Worship Centre Events//EN',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Royal Temple Worship Centre Events',
  ];
  for (const event of events || []) {
    const { start, end, allDay } = eventTimes(event);
    const category = CATEGORY_LABELS[event.category] || event.category;
    lines.push(
      'BEGIN:VEVENT',
      `UID:rtwc-event-${event.id}@royaltemple.org`,
      `DTSTAMP:${stamp}`,
      ...(allDay
        ? [`DTSTART;VALUE=DATE:${icsDate(start)}`, `DTEND;VALUE=DATE:${icsDate(end)}`]
        : [`DTSTART:${icsDateTime(start)}`, `DTEND:${icsDateTime(end)}`]),
      `SUMMARY:${escapeICS(event.title)}`,
      ...(event.description ? [`DESCRIPTION:${escapeICS(event.description)}`] : []),
      ...(event.location ? [`LOCATION:${escapeICS(event.location)}`] : []),
      ...(category ? [`CATEGORIES:${escapeICS(category)}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return new Response(`${lines.map(fold).join('\r\n')}\r\n`, {
    headers: {
      ...CORS,
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="royal-temple-events.ics"',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method !== 'GET') return json({ success: false, data: null, message: 'Use GET.' }, 405);

  const url = new URL(request.url);
  // The path after /feeds, for example /facebook/photos.
  const route = url.pathname.replace(/^.*?\/feeds(?=\/|$)/, '') || '/';
  tidyCache();

  switch (route) {
    case '/facebook/live-status': return facebookLiveStatus();
    case '/facebook/latest-live': return facebookLatestLive();
    case '/facebook/photos': return facebookPhotos(url.searchParams.get('after'));
    case '/youtube/live-status': return youtubeStatus('live-status', url.searchParams.get('videoId') || '');
    case '/youtube/latest-live': return youtubeStatus('latest-live', url.searchParams.get('videoId') || '');
    case '/events/calendar.ics': return calendarFeed();
    default: return json({ success: false, data: null, message: 'Not found.' }, 404);
  }
});
