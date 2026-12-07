const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const native = CSS.supports('animation-timeline: view()');
const progress = document.querySelector('.page-progress'),
  app = document.querySelector('#app');
let observer = null;
function mount() {
  observer?.disconnect();
  observer = null;
  const story = app.querySelector('.about-wrap') || app.querySelector('.landing-story');
  progress.hidden = !story || reduced.matches;
  document.documentElement.classList.toggle('motion-fallback', !native && !reduced.matches);
  if (!story || native || reduced.matches || !('IntersectionObserver' in window)) return;
  observer = new IntersectionObserver(
    entries => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.remove('waiting');
          observer?.unobserve(e.target);
        }
      }
    },
    { threshold: 0.1 },
  );
  for (const el of story.querySelectorAll('[data-reveal]')) {
    if (el.getBoundingClientRect().top > innerHeight) {
      el.classList.add('waiting');
      observer.observe(el);
    }
  }
}
new MutationObserver(mount).observe(app, { childList: true });
reduced.addEventListener?.('change', mount);
mount();
// Only decorative progress bar; no interception of wheel/touch or scanner input.
if (!native) {
  let scheduled = false;
  addEventListener(
    'scroll',
    () => {
      if (scheduled || progress.hidden) return;
      scheduled = true;
      requestAnimationFrame(() => {
        const span = document.documentElement.scrollHeight - innerHeight;
        progress.style.transform =
          'scaleX(' + Math.max(0, Math.min(1, span > 0 ? scrollY / span : 0)) + ')';
        scheduled = false;
      });
    },
    { passive: true },
  );
}
