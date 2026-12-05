/* Google Analytics, through the church's Google tag (a Tag Manager container),
   loaded only after the visitor agrees.

   The Google tag GTM-KN5L3LQB holds the Analytics tag for G-LRP53NHWT6. The Tag
   Manager container GTM-WSVBXMFK is loaded with it, for any other tags the church
   adds there; both share one dataLayer and the same consent. When set:
   - a visitor who has not chosen yet sees a short notice with "Allow analytics"
     and "No thanks";
   - Google's script is fetched only after "Allow analytics";
   - the choice is remembered in this browser, and a "Cookie settings" button in
     the footer brings the notice back so it can be changed.
   Admin pages do not load this file, so admins are never counted. */

(() => {
  // From Tag Manager (or Analytics > Admin > Data streams > Google tag). Looks like GTM-XXXXXXX.
  const CONTAINER_ID = 'GTM-KN5L3LQB';
  // The church's Tag Manager container, for tags added later in tagmanager.google.com.
  // Do not add another Analytics tag for G-LRP53NHWT6 there: visits would be counted twice.
  const TAG_MANAGER_ID = 'GTM-WSVBXMFK';
  // The Analytics property inside that container, used to switch it off if the visitor changes their mind.
  const MEASUREMENT_ID = 'G-LRP53NHWT6';
  if (!/^GTM-[A-Z0-9]+$/.test(CONTAINER_ID)) return;

  const STORAGE_KEY = 'rtwc-analytics-consent';
  let loaded = false;

  function readChoice() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch (error) {
      return null; // storage blocked: ask again on each visit, never assume yes
    }
  }

  function saveChoice(value) {
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch (error) {
      // Storage blocked: the choice still applies to this page view.
    }
  }

  // Removes the _ga cookies GA set, for a visitor who changes their mind.
  function clearCookies() {
    document.cookie.split(';').forEach(cookie => {
      const name = cookie.split('=')[0].trim();
      if (!name.startsWith('_ga')) return;
      const expire = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
      document.cookie = expire;
      document.cookie = `${expire}; domain=.${location.hostname.replace(/^www\./, '')}`;
    });
  }

  function loadAnalytics() {
    if (loaded) return;
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() { window.dataLayer.push(arguments); };
    // Consent mode, the way Analytics reads it: everything denied by default, then
    // an update for the one thing the visitor allowed. The advertising signals stay
    // denied on purpose (the site shows no ads), so Analytics' consent page will
    // always report a 0% rate for those; that is expected.
    window.gtag('consent', 'default', {
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      functionality_storage: 'denied',
      personalization_storage: 'denied',
      security_storage: 'granted'
    });
    window.gtag('consent', 'update', { analytics_storage: 'granted' });
    // No Google signals or ad personalisation: the counts are for the church only.
    window.gtag('set', { allow_google_signals: false, allow_ad_personalization_signals: false });
    window.gtag('js', new Date());

    // Tag Manager's start event, as in its standard snippet.
    window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });

    // Google's own snippets, written as a file because the site allows no inline scripts.
    [CONTAINER_ID, TAG_MANAGER_ID].forEach(id => {
      if (!/^GTM-[A-Z0-9]+$/.test(id)) return;
      const script = document.createElement('script');
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtm.js?id=${id}`;
      document.head.append(script);
    });
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  let notice = null;

  function closeNotice() {
    if (notice) notice.remove();
    notice = null;
  }

  function showNotice() {
    if (notice) return;
    notice = element('section', 'consent-notice');
    notice.setAttribute('aria-labelledby', 'consent-notice-title');

    const title = element('h2', 'consent-notice-title', 'Counting visits to this website');
    title.id = 'consent-notice-title';
    const text = element('p', 'consent-notice-text',
      'May we use Google Analytics cookies to count visits? It shows us which pages help people. We do not use it for advertising.');

    const actions = element('div', 'consent-notice-actions');
    const allow = element('button', 'button', 'Allow analytics');
    allow.type = 'button';
    const decline = element('button', 'button-plain', 'No thanks');
    decline.type = 'button';

    allow.addEventListener('click', () => {
      saveChoice('granted');
      closeNotice();
      loadAnalytics();
    });
    decline.addEventListener('click', () => {
      saveChoice('denied');
      closeNotice();
      if (loaded) {
        // GA cannot be unloaded from a page that is open; tell it consent was
        // withdrawn, stop it and clear its cookies.
        window.gtag('consent', 'update', { analytics_storage: 'denied' });
        window[`ga-disable-${MEASUREMENT_ID}`] = true;
        clearCookies();
      }
    });

    actions.append(allow, decline);
    notice.append(title, text, actions);
    document.body.append(notice);
  }

  // "Cookie settings" in the footer, so the choice can be changed later.
  function addFooterButton() {
    const small = document.querySelector('.site-footer .footer-small');
    if (!small) return;
    const button = element('button', 'consent-settings', 'Cookie settings');
    button.type = 'button';
    button.addEventListener('click', showNotice);
    small.append(' ', button);
  }

  function start() {
    addFooterButton();
    const choice = readChoice();
    if (choice === 'granted') loadAnalytics();
    else if (choice !== 'denied') showNotice();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
