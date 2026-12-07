/* Google Analytics on every public page, without asking first.

   The Google tag GTM-KN5L3LQB holds the Analytics tag for G-LRP53NHWT6 and is
   loaded on every page view. The Tag Manager container GTM-WSVBXMFK is loaded
   by the <head> (see js/tag-manager.js); both share one dataLayer and the same
   consent settings. Advertising signals and Google signals stay off.

   A visitor can still opt out with "Cookie settings" in the footer: the choice
   is remembered in this browser, Analytics is stopped and its cookies removed.
   Admin pages do not load this file, so admins are never counted. */

(() => {
  // From Tag Manager (or Analytics > Admin > Data streams > Google tag). Looks like GTM-XXXXXXX.
  const CONTAINER_ID = 'GTM-KN5L3LQB';
  // The Analytics property inside that container, used to switch it off for a visitor who opts out.
  const MEASUREMENT_ID = 'G-LRP53NHWT6';
  if (!/^GTM-[A-Z0-9]+$/.test(CONTAINER_ID)) return;

  const STORAGE_KEY = 'rtwc-analytics-consent'; // 'denied' once a visitor opts out
  let loaded = false;

  function readChoice() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch (error) {
      return null;
    }
  }

  function saveChoice(value) {
    try {
      if (value) localStorage.setItem(STORAGE_KEY, value);
      else localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
      // Storage blocked: the choice still applies to this page view.
    }
  }

  // Removes the _ga cookies GA set, for a visitor who opts out.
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
    window[`ga-disable-${MEASUREMENT_ID}`] = false;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
    window.gtag('consent', 'update', { analytics_storage: 'granted' });
    // No Google signals or ad personalisation: the counts are for the church only.
    window.gtag('set', { allow_google_signals: false, allow_ad_personalization_signals: false });

    // Google's own snippet, written as a file because the site allows no inline scripts.
    // Do not add an Analytics tag for G-LRP53NHWT6 in GTM-WSVBXMFK: visits would be counted twice.
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtm.js?id=${CONTAINER_ID}`;
    document.head.append(script);
  }

  function stopAnalytics() {
    if (window.gtag) window.gtag('consent', 'update', { analytics_storage: 'denied' });
    window[`ga-disable-${MEASUREMENT_ID}`] = true;
    clearCookies();
  }

  // "Cookie settings" in the footer: one button that turns counting off or back on.
  function addFooterButton() {
    const small = document.querySelector('.site-footer .footer-small');
    if (!small) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'consent-settings';
    const label = () => {
      const off = readChoice() === 'denied';
      button.textContent = off ? 'Count my visits again' : 'Stop counting my visits';
      button.setAttribute('aria-pressed', String(off));
    };
    label();
    button.addEventListener('click', () => {
      if (readChoice() === 'denied') {
        saveChoice(null);
        loadAnalytics();
        if (loaded) window.gtag('consent', 'update', { analytics_storage: 'granted' });
        window[`ga-disable-${MEASUREMENT_ID}`] = false;
      } else {
        saveChoice('denied');
        stopAnalytics();
      }
      label();
    });
    small.append(' ', button);
  }

  function start() {
    addFooterButton();
    if (readChoice() !== 'denied') loadAnalytics();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
