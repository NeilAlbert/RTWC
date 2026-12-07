/**
 * admin/js/adminAuth.js: the Supabase client, the session and the page guard.
 *
 * Loaded in the <head> of every admin page, after /js/supabase-config.js and the
 * Supabase library, before anything is drawn.
 * - The Supabase session lives in sessionStorage, so closing the tab signs the
 *   admin out. The library refreshes the hour-long access token by itself.
 * - Every page except the login page is guarded: without a session the browser
 *   is sent to the login page. The login page (marked with
 *   data-admin-page="login" on <html>) never runs that check, so there is no
 *   redirect loop. With a session it goes straight to the dashboard.
 * - After 30 minutes without a click, key press or scroll the admin is signed out.
 * - The reason for a sign-out is kept for the login page to show once.
 *
 * Nothing here is trusted for access: Supabase checks every request against the
 * row level security rules, which only let users listed in public.admins in.
 * Requests are made in adminApi.js, not here.
 */
(function () {
  'use strict';

  var SESSION_KEY = 'rtwc_admin_session';
  var ACTIVE_KEY = 'rtwc_admin_last_active';
  var NOTICE_KEY = 'rtwc_admin_notice';
  var LOGIN_URL = '/admin/login.html';
  var HOME_URL = '/admin/dashboard.html';
  var IDLE_LIMIT_MS = 30 * 60 * 1000;
  var CHECK_EVERY_MS = 15 * 1000;

  var isLoginPage = document.documentElement.getAttribute('data-admin-page') === 'login';
  var lastWrite = 0;
  var signingOut = false; // set while the admin logs out on purpose

  /* sessionStorage throws when the browser blocks it. The admin then stays signed out. */
  function read(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function write(key, value) {
    try {
      if (value === null) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, value);
      return true;
    } catch (err) {
      return false;
    }
  }

  /* The library reads and writes the session through this, so it stays in this tab only. */
  var tabStorage = {
    getItem: read,
    setItem: function (key, value) { write(key, value); },
    removeItem: function (key) { write(key, null); },
  };

  var config = window.RTWC_SUPABASE;
  var client = window.supabase && config
    ? window.supabase.createClient(config.url, config.anonKey, {
      auth: {
        storage: tabStorage,
        storageKey: SESSION_KEY,
        persistSession: true,
        autoRefreshToken: true,
        // Only the login page takes a session from the address bar: that is where
        // Google sign-ins come back to.
        detectSessionInUrl: isLoginPage,
        // PKCE: Google sign-ins come back with a one-time code (?code=...), which the
        // library swaps for a session using a secret it kept in this tab. No token
        // ever appears in the address bar.
        flowType: 'pkce',
      },
    })
    : null;

  /** The stored session, or null. Read straight from storage so the guard runs before the library loads it. */
  function storedSession() {
    try {
      var session = JSON.parse(read(SESSION_KEY));
      return session && session.access_token && session.refresh_token ? session : null;
    } catch (err) {
      return null;
    }
  }

  /** The current access token, for code that only needs to know someone is signed in. */
  function getToken() {
    var session = storedSession();
    return session ? session.access_token : null;
  }

  function isIdle() {
    var last = Number(read(ACTIVE_KEY));
    return last > 0 && Date.now() - last > IDLE_LIMIT_MS;
  }

  function markActive() {
    var now = Date.now();
    if (now - lastWrite < 5000) return;
    lastWrite = now;
    write(ACTIVE_KEY, String(now));
  }

  /** Called after a sign-in or a password change. False when the browser did not keep the session. */
  function startSession() {
    lastWrite = 0;
    markActive();
    return Boolean(storedSession());
  }

  /**
   * Forgets the session and opens the login page.
   * reason: 'expired', 'idle' or 'logged-out'. The login page shows the matching message.
   */
  function endSession(reason) {
    write(SESSION_KEY, null);
    write(ACTIVE_KEY, null);
    if (reason) write(NOTICE_KEY, reason);
    if (!isLoginPage) window.location.replace(LOGIN_URL);
  }

  /** The reason for the last sign-out, read once. */
  function takeNotice() {
    var reason = read(NOTICE_KEY);
    write(NOTICE_KEY, null);
    return reason;
  }

  function checkSession() {
    if (!storedSession()) return;
    if (isIdle()) endSession('idle');
  }

  window.AdminAuth = {
    client: client,
    getToken: getToken,
    startSession: startSession,
    endSession: endSession,
    takeNotice: takeNotice,
    /** Called just before a deliberate log out, so it is not reported as an expired session. */
    markSigningOut: function () { signingOut = true; },
    homeUrl: HOME_URL,
  };

  if (client) {
    // The library signs out when the refresh token is refused, for example after
    // the password was changed in another browser.
    client.auth.onAuthStateChange(function (event) {
      if (event === 'SIGNED_OUT' && !isLoginPage && !signingOut) endSession('expired');
    });
  }

  if (isLoginPage) {
    // Never redirects to itself. A stale session is dropped. A live one goes to the dashboard.
    checkSession();
    if (storedSession()) window.location.replace(HOME_URL);
    return;
  }

  if (!storedSession()) {
    endSession(null);
    return;
  }
  checkSession();
  if (!storedSession()) return;

  markActive();
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(function (name) {
    window.addEventListener(name, markActive, { passive: true, capture: true });
  });
  window.setInterval(checkSession, CHECK_EVERY_MS);
  // Timers are slowed in a background tab, so the check also runs on return to it.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) checkSession();
  });
})();
