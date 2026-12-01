/* Restrained page motion: Lenis smooth scrolling, a word-by-word fade on the page
   title and a short fade-up on section headings as they come into view.
   Libraries are in assets/vendor (GSAP 3.13.0 with ScrollTrigger and SplitText,
   Lenis 1.3.4). The title and heading effects are plain-JS versions of the
   React Bits "SplitText" and "FadeContent" components.

   Nothing runs when the visitor asks for reduced motion or a library failed to
   load, and content is never hidden without JavaScript. */

(() => {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (reducedMotion.matches) return;
  if (!window.gsap || !window.ScrollTrigger || !window.SplitText || !window.Lenis) return;

  const { gsap, ScrollTrigger, SplitText, Lenis } = window;
  gsap.registerPlugin(ScrollTrigger, SplitText);

  const root = document.documentElement;
  const EASE = 'power2.out';

  // Smooth scrolling. Lenis runs on GSAP's clock so ScrollTrigger stays in step.
  const lenis = new Lenis({ duration: 1.1, smoothWheel: true });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add(time => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);

  // In-page links (such as "See service times" and the skip link) scroll smoothly,
  // then move keyboard focus to the target as a normal jump would.
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"]');
    if (!link || link.getAttribute('href').length < 2) return;
    const target = document.getElementById(link.getAttribute('href').slice(1));
    if (!target) return;
    event.preventDefault();
    // Where the site header is sticky (wider screens), stop below it rather than behind it.
    const header = document.querySelector('.site-header');
    const isSticky = header && ['sticky', 'fixed'].includes(getComputedStyle(header).position);
    const headerHeight = isSticky ? header.offsetHeight : 0;
    lenis.scrollTo(target, {
      offset: -(headerHeight + 16),
      onComplete: () => {
        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      }
    });
    history.pushState(null, '', link.hash);
  });

  // The page loader (js/loader.js) blocks scrolling while it is shown. Keep Lenis
  // stopped until it has gone, then start the title animation.
  function whenLoaderGone(callback) {
    if (!root.classList.contains('show-loader')) {
      callback();
      return;
    }
    lenis.stop();
    const observer = new MutationObserver(() => {
      if (root.classList.contains('show-loader')) return;
      observer.disconnect();
      lenis.start();
      callback();
    });
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
  }

  // Page title: words rise and fade in one after another.
  const title = document.querySelector('main h1');
  if (title) {
    const split = SplitText.create(title, { type: 'words', aria: 'auto' });
    gsap.set(split.words, { opacity: 0, y: 12 });
    whenLoaderGone(() => {
      gsap.to(split.words, {
        opacity: 1,
        y: 0,
        duration: 0.6,
        ease: EASE,
        stagger: 0.05,
        onComplete: () => split.revert()
      });
    });
  }

  // Section headings fade up once as they scroll into view.
  gsap.utils.toArray('main section h2').forEach(heading => {
    gsap.from(heading, {
      opacity: 0,
      y: 16,
      duration: 0.5,
      ease: EASE,
      scrollTrigger: { trigger: heading, start: 'top 90%', once: true }
    });
  });

  // Lists filled in later from the API change the page height.
  window.addEventListener('load', () => ScrollTrigger.refresh());

  // If the visitor turns on reduced motion while the page is open, stop everything.
  reducedMotion.addEventListener('change', event => {
    if (!event.matches) return;
    lenis.destroy();
    ScrollTrigger.getAll().forEach(trigger => trigger.kill());
    gsap.globalTimeline.clear();
    gsap.set('main h1, main h1 *, main section h2', { clearProps: 'opacity,transform' });
  });
})();
