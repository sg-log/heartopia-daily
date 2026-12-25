/* GA4 requires opt-in. Aggregate counters honor stored exclusions. */
(function () {
  'use strict';
  const ID = 'G-6N7VWBC1C1';
  const BASE = 'https://sg-log.github.io/heartopia-daily/';
  const CONSENT = 'heartopiaAnalyticsConsent.v1';
  const EXCLUDED = 'heartopiaAccessExcluded.v1';
  const DISABLE = 'ga-disable-' + ID;
  let started = false;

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
    if (Array.from(u.searchParams.keys()).some(key => !['utm_source', 'utm_medium', 'utm_campaign', 'analytics_debug', 'no_track'].includes(key))) return true;
    if (Array.from(u.searchParams.keys()).some(key => u.searchParams.getAll(key).length !== 1)) return true;
    const hasCampaign = ['utm_source', 'utm_medium', 'utm_campaign'].some(key => u.searchParams.has(key));
    if (hasCampaign && !(u.searchParams.get('utm_source') === 'discord' && u.searchParams.get('utm_medium') === 'social' && u.searchParams.get('utm_campaign') === 'friends')) return true;
    return false;
  }
  function referrer() {
    try {
      const u = new URL(document.referrer);
      return /^https?:$/.test(u.protocol) && u.origin !== location.origin ? u.origin + '/' : '';
    } catch (_) { return ''; }
  }
  function pageInfo() {
    const codes = location.pathname.endsWith('/codes.html');
    return {
      page_location: BASE + (codes ? 'codes.html' : ''),
      page_title: codes ? 'ハートピアのギフトコード一覧｜Heartopia Daily' : 'Heartopia Daily｜ハートピアの今日の採取場所・天気',
      page_referrer: referrer()
    };
  }
  function campaign() {
    const p = new URL(location.href).searchParams;
    // Only this deliberately chosen public channel label is copied into GA.
    if (p.get('utm_source') === 'discord' && p.get('utm_medium') === 'social' && p.get('utm_campaign') === 'friends') {
      return { campaign_source: 'discord', campaign_medium: 'social', campaign_name: 'friends' };
    }
    return {};
  }
  function clearAnalyticsCookies() {
    for (const item of document.cookie.split(';')) {
      const name = item.trim().split('=')[0];
      if (name !== '_ga' && name !== '_ga_6N7VWBC1C1') continue;
      document.cookie = name + '=; Max-Age=0; path=/heartopia-daily/; SameSite=Lax; Secure';
    }
  }
  function stop() {
    window[DISABLE] = true;
    clearAnalyticsCookies();
  }
  function start() {
    if (started || isExcluded() || read(CONSENT) !== 'granted') return;
    started = true;
    window[DISABLE] = false;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('consent', 'default', {
      analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied'
    });
    window.gtag('js', new Date());
    window.gtag('config', ID, Object.assign({
      send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_domain: 'none', cookie_path: '/heartopia-daily/', cookie_expires: 60 * 60 * 24 * 395,
      cookie_flags: 'SameSite=Lax;Secure'
    }, pageInfo(), campaign(), new URL(location.href).searchParams.get('analytics_debug') === '1' ? { debug_mode: true } : {}));
    window.gtag('event', 'page_view', Object.assign({ send_to: ID }, pageInfo(), campaign()));
    const script = document.createElement('script');
    script.id = 'heartopia-ga4';
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + ID;
    document.head.appendChild(script);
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
  function render() {
    const status = document.querySelector('[data-analytics-status]');
    if (!status) return;
    const value = read(CONSENT);
    const blocked = privacySignal() || read(EXCLUDED) === '1';
    let message = blocked ? 'このブラウザーは端末設定により集計対象外です。' :
      value === 'denied' ? 'このブラウザーの集計は停止中です。' :
      value === 'granted' ? (siteEnabled() ? 'サイト内集計とGoogle解析が有効です。' : '従来のアクセスカウンターとGoogle解析が有効です。') :
      'サイト内集計のみ有効です。Google解析はオフです。';
    try { localStorage.getItem(CONSENT); } catch (_) { message = '保存領域が使えないため、計測しません。'; }
    status.textContent = message;
    document.querySelector('[data-analytics-deny]').hidden = value === 'denied';
    document.querySelector('[data-site-only]').hidden = value !== 'denied' && value !== 'granted';
    document.querySelector('[data-analytics-allow]').hidden = value === 'granted' || value === 'denied' || blocked;
  }
  function setConsent(value) {
    try {
      localStorage.removeItem(USAGE);
      localStorage.setItem(CONSENT, value);
      if (value === 'denied') localStorage.removeItem(HISTORY);
      else localStorage.setItem(USAGE, 'yes');
    } catch (_) {
      document.querySelectorAll('[data-analytics-status]').forEach(el => { el.textContent = '設定を保存できないため、計測しません。'; });
      stop(); return;
    }
    if (value !== 'denied') visit();
    if (value === 'granted') start(); else stop();
    render();
    // Unload the already loaded library, including engagement timers, on withdrawal.
    if (value !== 'granted' && started) location.reload();
  }
  window.heartopiaAnalytics = { isExcluded, track };
  window[DISABLE] = true;
  function init() {
    document.querySelectorAll('[data-analytics-allow]').forEach(el => el.addEventListener('click', () => setConsent('granted')));
    document.querySelectorAll('[data-analytics-deny]').forEach(el => el.addEventListener('click', () => setConsent('denied')));
    document.querySelectorAll('[data-site-only]').forEach(el => el.addEventListener('click', () => setConsent('site')));
    render(); start(); initUsage();
  }
  window.addEventListener('heartopia:access-exclusion-change', () => {
    if (isExcluded()) { stop(); if (started) location.reload(); } else start();
    render();
  });
  window.addEventListener('storage', event => {
    if (![CONSENT, EXCLUDED, USAGE].includes(event.key) && event.key !== null) return;
    if (read(CONSENT) !== 'granted' || isExcluded()) { stop(); if (started) location.reload(); } else start();
    render();
    if (event.key === USAGE && event.newValue === "yes") visit();
  });
  window.addEventListener('hashchange', () => {
    if (isExcluded()) { stop(); if (started) location.reload(); }
    render();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
}());
