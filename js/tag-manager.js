/* Google Tag Manager container GTM-WSVBXMFK, set up before it loads.

   The container itself is loaded on every page by the <script async> tag in the
   <head>, right after this file, so Tag Manager's "Test your website" finds it.
   This file must run first (no defer or async on it): it sets consent mode to
   "denied" for everything, so Google's tags in the container store nothing until
   the visitor clicks "Allow analytics" (js/analytics.js then updates consent).
   Tags from other companies added in Tag Manager do not follow consent mode on
   their own: give them a consent check there, and allow their addresses in the
   Content-Security-Policy in render.yaml. */

(() => {
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };

  window.gtag('consent', 'default', {
    analytics_storage: 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    functionality_storage: 'denied',
    personalization_storage: 'denied',
    security_storage: 'granted'
  });

  // A visitor who allowed analytics on an earlier visit.
  let choice = null;
  try {
    choice = localStorage.getItem('rtwc-analytics-consent');
  } catch (error) {
    // Storage blocked: stay denied.
  }
  if (choice === 'granted') window.gtag('consent', 'update', { analytics_storage: 'granted' });

  window.gtag('js', new Date());
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
})();
