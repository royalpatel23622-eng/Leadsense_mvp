(() => {
  let analyticsGranted = false;
  const pendingEvents = [];
  window.leadSenseTrack = name => {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(name)) return;
    if (!analyticsGranted) return;
    if (typeof window.gtag === 'function' && window.__leadSenseGaLoaded) window.gtag('event', name);
    else if (pendingEvents.length < 20) pendingEvents.push(name);
  };
  const menu = document.querySelector('[data-menu-toggle]');
  const nav = document.querySelector('[data-site-nav]');
  menu?.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    menu.setAttribute('aria-expanded', String(open));
  });

  let banner = document.querySelector('#consentBanner');
  if (!banner) {
    banner = document.createElement('aside');
    banner.id = 'consentBanner';
    banner.className = 'consent-banner';
    banner.setAttribute('aria-label', 'Analytics choice');
    banner.hidden = true;
    const text = document.createElement('p');
    text.append('Allow optional analytics to help us understand which public pages are useful? Analytics stays off unless you choose to allow it. ');
    const privacy = document.createElement('a'); privacy.href = '/privacy.html'; privacy.textContent = 'Privacy Policy'; text.append(privacy);
    const actions = document.createElement('div'); actions.className = 'consent-actions';
    const reject = document.createElement('button'); reject.dataset.consent = 'reject'; reject.textContent = 'No thanks';
    const accept = document.createElement('button'); accept.dataset.consent = 'accept'; accept.className = 'accept'; accept.textContent = 'Allow analytics';
    actions.append(reject, accept); banner.append(text, actions); document.body.append(banner);
  }
  const preferenceButton = document.createElement('button');
  preferenceButton.type = 'button'; preferenceButton.className = 'analytics-preferences'; preferenceButton.textContent = 'Analytics settings';
  preferenceButton.addEventListener('click', () => { banner.hidden = false; });
  document.querySelector('.footer-bottom')?.append(preferenceButton);
  const buttons = document.querySelectorAll('[data-consent]');
  let measurementId = null;
  const loadAnalytics = async () => {
    if (!measurementId) {
      const response = await fetch('/api/public-config', { credentials: 'omit' });
      if (!response.ok) return;
      const config = await response.json();
      measurementId = config?.analytics?.measurementId;
    }
    if (!/^G-[A-Z0-9]+$/.test(measurementId || '') || window.__leadSenseGaLoaded) return;
    window.__leadSenseGaLoaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function(){ window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', measurementId, { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false });
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    document.head.append(script);
    window.gtag('event', 'page_view', { page_path: location.pathname });
    window.leadSenseTrack = name => {
      if (analyticsGranted && typeof name === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(name)) window.gtag('event', name);
    };
    for (const name of pendingEvents.splice(0, 20)) window.gtag('event', name);
    document.addEventListener('click', event => {
      const target = event.target.closest('[data-track]');
      if (target) window.leadSenseTrack(target.dataset.track);
    });
  };
  let choice = null;
  try { choice = localStorage.getItem('leadsense-analytics-consent'); } catch {}
  analyticsGranted = choice === 'accepted';
  if (analyticsGranted) loadAnalytics().catch(() => {});
  else if (!choice && banner) banner.hidden = false;
  buttons.forEach(button => button.addEventListener('click', async () => {
    const accepted = button.dataset.consent === 'accept';
    try { localStorage.setItem('leadsense-analytics-consent', accepted ? 'accepted' : 'rejected'); } catch {}
    analyticsGranted = accepted;
    if (!accepted) { try { window.gtag?.('consent', 'update', { analytics_storage: 'denied' }); } catch {} }
    if (!accepted) pendingEvents.length = 0;
    if (banner) banner.hidden = true;
    if (accepted) await loadAnalytics().catch(() => {});
  }));

  const form = document.querySelector('#contactForm');
  form?.addEventListener('submit', async event => {
    event.preventDefault();
    const status = form.querySelector('[role="status"]');
    const submit = form.querySelector('[type="submit"]');
    status.hidden = true;
    submit.disabled = true;
    submit.textContent = 'Sending…';
    try {
      const payload = Object.fromEntries(new FormData(form).entries());
      const response = await fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || 'The message could not be sent. Please try again.');
      form.reset();
      status.textContent = 'Thanks — your message was sent. The LeadSense team can follow up using the email you provided.';
      status.className = 'form-status';
      status.hidden = false;
      window.leadSenseTrack?.('contact_submitted');
    } catch (error) {
      status.textContent = error.message;
      status.className = 'form-status error';
      status.hidden = false;
    } finally {
      submit.disabled = false;
      submit.textContent = 'Send message';
    }
  });
})();
