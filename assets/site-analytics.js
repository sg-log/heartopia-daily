/* First-party aggregate counts. Retain earlier browser exclusions. */
(function () {
  'use strict';
  const CONSENT = 'heartopiaAnalyticsConsent.v1';
  const EXCLUDED = 'heartopiaAccessExcluded.v1';
  function read(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }
  function isExcluded() {
    if (read(CONSENT) === 'denied' || privacySignal()) return true;
    const u = new URL(location.href);
    if (u.origin !== 'https://sg-log.github.io' ||
        !['/heartopia-daily/', '/heartopia-daily/index.html', '/heartopia-daily/codes.html'].includes(u.pathname)) return true;
    if (u.searchParams.has('admin') || u.searchParams.get('no_track') === '1' || navigator.webdriver) return true;
    if (!['', '#today', '#puzzles', '#about', '#weather', '#gift-codes'].includes(u.hash)) return true;
    try { if (localStorage.getItem(EXCLUDED) === '1') return true; } catch (_) { return true; }
    // Unknown query fields may contain private import/backup/admin information.
    if (Array.from(u.searchParams.keys()).some(key => !['utm_source', 'utm_medium', 'utm_campaign', 'no_track'].includes(key))) return true;
    if (Array.from(u.searchParams.keys()).some(key => u.searchParams.getAll(key).length !== 1)) return true;
    const hasCampaign = ['utm_source', 'utm_medium', 'utm_campaign'].some(key => u.searchParams.has(key));
    if (hasCampaign && !(u.searchParams.get('utm_source') === 'discord' && u.searchParams.get('utm_medium') === 'social' && u.searchParams.get('utm_campaign') === 'friends')) return true;
    return false;
  }
  const USAGE = 'heartopiaUsageConsent.v1';
  const HISTORY = 'heartopiaUsageDays.v1';
  const events = ['botGuide','botAdd','discordCopy','imageShare','codesView','codeCopy','puzzles'];
  let viewedCodes = false;
  function privacySignal() {
    return navigator.globalPrivacyControl === true || navigator.doNotTrack === '1';
  }
  function siteEnabled() {
    const value = read(CONSENT);
    // Respect the previous Google-only choice and all explicit refusals.
    return value === null || value === 'site' || (value === 'granted' && read(USAGE) === 'yes');
  }
  function enabled() {
    return !isExcluded() && siteEnabled() && !!navigator.locks?.request &&
      typeof WEATHER_API_URL === 'string' && !!WEATHER_API_URL;
  }
  function postUsage(payload) {
    return fetch(WEATHER_API_URL, {
      method:'POST', credentials:'omit', referrerPolicy:'no-referrer', keepalive:true,
      headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify(payload), signal:AbortSignal.timeout(15000)
    });
  }
  async function track(event) {
    try {
      if (!enabled() || !events.includes(event)) return;
      await postUsage({action:'recordUsage',event,date:jstDateValue()});
    } catch (_) { /* Metrics must never interrupt sharing or copying. */ }
  }
  async function visit() {
    try {
      if (!enabled()) return;
      if (!viewedCodes && location.pathname.endsWith('/codes.html')) {
        viewedCodes = true;
        track('codesView');
      }
      await navigator.locks.request('heartopiaUsageDay.v1',async () => {
        if (!enabled()) return;
        const date = jstDateValue();
        const today = Date.parse(date)/86400000;
        const raw = read(HISTORY);
        const days = JSON.parse(raw || '[]');
        if (!Array.isArray(days) || days.includes(today)) return;
        const prior = [...new Set(days.filter(n=>Number.isInteger(n)&&n<today&&today-n<28))].sort((a,b)=>b-a);
        const gaps = [1,2,3,4,5,6,11,12,19,20,27].map(k=>prior[k-1] == null ? 28 : today-prior[k-1]);
        localStorage.setItem(HISTORY,raw || '[]');
        const response = await postUsage({action:'recordUsage',event:'visit',date,fresh:days.length===0,gaps});
        const data = await response.json();
        if (enabled() && response.ok && data.ok === true && data.date === date) {
          localStorage.setItem(HISTORY,JSON.stringify([today,...prior]));
        }
      });
    } catch (_) { /* Leave failed visits eligible on the next page load. */ }
  }
  function initUsage() {
    const guide = document.querySelector('.discordBotGuide details');
    guide?.addEventListener('toggle',()=>{if (guide.open) track('botGuide');});
    const install = document.querySelector('.discordBotInstall');
    install?.addEventListener('click',()=>track('botAdd'));
    install?.addEventListener('auxclick',e=>{if(e.button===1) track('botAdd');});
    document.getElementById('shareTodayImageBtn')?.addEventListener('click',()=>track('imageShare'));
    visit();
  }
  // Expire only the two cookies previously set under this site's path.
  try {
    for (const key of ['_ga', '_ga_6N7VWBC1C1']) {
      if (document.cookie.split(';').some(item => item.trim().startsWith(key + '='))) {
        document.cookie = key + '=; Max-Age=0; Path=/heartopia-daily/; SameSite=Lax; Secure';
      }
    }
  } catch (_) { /* Cookie access may be disabled. */ }
  window.heartopiaAnalytics = { isExcluded, track };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUsage);
  else initUsage();
}());
