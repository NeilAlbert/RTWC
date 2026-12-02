/* Restrained page motion: Lenis smooth scrolling and one entrance, a word-by-word
   fade on the page title. Nothing moves on scroll.
   Libraries are in assets/vendor (GSAP 3.13.0 with SplitText, Lenis 1.3.4).
   The title effect is a plain-JS version of the React Bits "SplitText" component.

   Nothing runs when the visitor asks for reduced motion or a library failed to
   load, and content is never hidden without JavaScript. */

(() => {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (reducedMotion.matches) return;
  if (!window.gsap || !window.SplitText || !window.Lenis) return;

  const { gsap, SplitText, Lenis } = window;
  gsap.registerPlugin(SplitText);

  const root = document.documentElement;
  // power4.out matches cubic-bezier(0.22, 1, 0.36, 1), the curve in --transition.
  const EASE = 'power4.out';

  // Smooth scrolling, run on GSAP's clock.
  const lenis = new Lenis({ duration: 1.1, smoothWheel: true });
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

  // Page title: words rise and fade in one after another. The title is hidden at once,
  // but split into words only after the web fonts have loaded, so each word is measured
  // in its real font. If the fonts take too long, the title is shown without the effect.
  const title = document.querySelector('main h1');
  if (title) {
    gsap.set(title, { autoAlpha: 0 });
    const fontsReady = document.fonts ? document.fonts.ready : Promise.resolve();
    const tooSlow = new Promise(resolve => setTimeout(() => resolve('slow'), 3000));
    Promise.race([fontsReady, tooSlow]).then(result => {
      if (result === 'slow') {
        gsap.set(title, { clearProps: 'opacity,visibility' });
        return;
      }
      const split = SplitText.create(title, { type: 'words', aria: 'auto' });
      gsap.set(split.words, { opacity: 0, y: 12 });
      gsap.set(title, { clearProps: 'opacity,visibility' });
      whenLoaderGone(() => {
        gsap.to(split.words, {
          opacity: 1,
          y: 0,
          duration: 0.5,
          ease: EASE,
          stagger: 0.05,
          onComplete: () => split.revert()
        });
      });
    });
  }

  // If the visitor turns on reduced motion while the page is open, stop everything.
  reducedMotion.addEventListener('change', event => {
    if (!event.matches) return;
    lenis.destroy();
    gsap.globalTimeline.clear();
    gsap.set('main h1, main h1 *', { clearProps: 'opacity,visibility,transform' });
  });
})();
