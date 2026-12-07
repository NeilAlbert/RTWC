/* Google Tag Manager container GTM-WSVBXMFK, set up before it loads.

   The container itself is loaded on every page by the <script async> tag in the
   <head>, right after this file, so Tag Manager's "Test your website" finds it.
   This file must run first (no defer or async on it): it sets consent mode.
   Analytics is allowed by default, unless this visitor opted out with "Cookie
   settings" in the footer (js/analytics.js). Advertising stays denied.
   Tags from other companies added in Tag Manager also need their addresses
   allowed in the Content-Security-Policy in render.yaml. */

(() => {
  // One address for the home page. Render serves /index.html as a real file and
  // cannot redirect it, so the address bar is changed to / here, before Analytics
  // reads it. The page itself does not reload.
  if (/\/index\.html$/.test(window.location.pathname)) {
    const path = window.location.pathname.replace(/index\.html$/, '');
    window.history.replaceState(window.history.state, '', path + window.location.search + window.location.hash);
  }

  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };

  // A visitor who opted out on an earlier visit.
  let choice = null;
  try {
    choice = localStorage.getItem('rtwc-analytics-consent');
  } catch (error) {
    // Storage blocked: count the visit as normal.
  }

  window.gtag('consent', 'default', {
    analytics_storage: choice === 'denied' ? 'denied' : 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    functionality_storage: 'denied',
    personalization_storage: 'denied',
    security_storage: 'granted'
  });

  window.gtag('js', new Date());
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
})();
