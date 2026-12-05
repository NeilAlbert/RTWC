/* Google Analytics 4, loaded only after the visitor agrees.

   Until MEASUREMENT_ID is filled in, this file does nothing. When it is set:
   - a visitor who has not chosen yet sees a short notice with "Allow analytics"
     and "No thanks";
   - Google's script is fetched only after "Allow analytics";
   - the choice is remembered in this browser, and a "Cookie settings" button in
     the footer brings the notice back so it can be changed.
   Admin pages do not load this file, so admins are never counted. */

(() => {
  // The GA4 measurement ID, from Analytics > Admin > Data streams. It looks like G-XXXXXXXXXX.
  const MEASUREMENT_ID = 'G-LRP53NHWT6';
  if (!/^G-[A-Z0-9]+$/.test(MEASUREMENT_ID)) return;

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
    window.gtag('consent', 'default', {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied'
    });
    window.gtag('js', new Date());
    window.gtag('config', MEASUREMENT_ID, { allow_google_signals: false, allow_ad_personalization_signals: false });

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
    document.head.append(script);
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
        // GA cannot be unloaded from a page that is open; stop it and clear its cookies.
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
