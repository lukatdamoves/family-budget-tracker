(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const config = window.FBT_CONFIG || {};
  const SUPABASE_URL = String(config.SUPABASE_URL || '').replace(/\/$/, '');
  const SUPABASE_ANON_KEY = String(config.SUPABASE_ANON_KEY || '');
  const TOKEN_KEY = 'fbt_session_token';
  const VAPID_PUBLIC_KEY = String(config.VAPID_PUBLIC_KEY || '');
  const PUSH_FUNCTION_URL = SUPABASE_URL ? `${SUPABASE_URL}/functions/v1/send-push` : '';
  const PROOF_FUNCTION_URL = SUPABASE_URL ? `${SUPABASE_URL}/functions/v1/proof` : '';
  const NOTIFY_POLL_MS = 30000;
  const MARKERS_PREFIX = 'fbt_notify_markers_';
  const FALLBACK_PROFILE_IDS = ['mom', 'dad', 'mau', 'maku', 'james'];
  const CATEGORIES = ['Groceries/Food', 'Snacks/Drinks', 'Transport', 'School/Work', 'Load/Data', 'Household', 'Medicine', 'Other'];
  const QUICK_REPLIES = [
    'Please cut spending on this',
    'OK, this is fine',
    'Too expensive, find cheaper next time',
    'Ask me first next time',
    'Wrong proof, please repost'
  ];
  const SPENDER_QUICK_REPLIES = ['Okay po', 'Noted po', 'Sorry po, will explain', 'Thank you po'];

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    me: null,
    profiles: [],
    entries: [],
    comments: [],
    reads: [],
    selectedMonth: currentMonth(),
    filter: 'all',
    selectedLoginProfile: '',
    openEntryId: null,
    openPanel: null,
    navStack: [],
    suppressPop: false,
    notifDismissed: false,
    currentTips: [],
    proofCache: {},
    swRegistration: null
  };

  let deferredInstallPrompt = null;
  let pollTimer = null;

  function configReady() {
    return SUPABASE_URL.startsWith('https://') && SUPABASE_ANON_KEY.length > 20 &&
      !SUPABASE_URL.includes('__SUPABASE') && !SUPABASE_ANON_KEY.includes('__SUPABASE');
  }

  function showStatus(message, type = 'ok') {
    const box = $('statusBox');
    box.textContent = message;
    box.className = `status ${type}`;
    box.classList.remove('hidden');
    window.clearTimeout(showStatus._timer);
    showStatus._timer = window.setTimeout(() => box.classList.add('hidden'), 6500);
  }

  function friendlyError(err) {
    const raw = String(err?.message || err || 'Something went wrong.');
    if (raw.includes('invalid session')) return 'Your session expired. Please log in again.';
    if (raw.includes('invalid PIN')) return 'Wrong PIN. Please try again.';
    if (raw.includes('setup already done')) return 'Setup is already done. Please log in.';
    if (raw.includes('proof photo')) return 'Please attach a clear proof photo. If it is too large, move closer and retake it.';
    if (raw.includes('insufficient_budget')) return 'Not enough budget for this amount.';
    if (raw.includes('Failed to fetch')) return 'Network problem. Check your internet connection and try again.';
    return raw;
  }

  async function rpc(fn, args = {}) {
    if (!configReady()) throw new Error('Supabase is not configured yet.');
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(args)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
    if (!res.ok) {
      const message = data?.message || data?.error_description || data?.hint || text || `Request failed (${res.status})`;
      throw new Error(message);
    }
    return data;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function fmtPeso(centavos) {
    const pesos = (Number(centavos) || 0) / 100;
    const sign = pesos < 0 ? '-' : '';
    return sign + '₱' + Math.abs(pesos).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtPesoShort(centavos) {
    const pesos = Math.round((Number(centavos) || 0) / 100);
    const sign = pesos < 0 ? '-' : '';
    return sign + '₱' + Math.abs(pesos).toLocaleString('en-PH');
  }

  function parsePesoToCentavos(value) {
    const n = Number(String(value).replace(/,/g, ''));
    if (!Number.isFinite(n) || n <= 0) throw new Error('Enter an amount greater than zero.');
    return Math.round(n * 100);
  }

  function parsePesoOrZero(value) {
    try { return parsePesoToCentavos(value); } catch (_) { return 0; }
  }

  function pad2(n) { return String(n).padStart(2, '0'); }
  function isoDate(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function todayISO() { return isoDate(new Date()); }
  function currentMonth() { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; }
  function monthOf(dateStr) { return String(dateStr || '').slice(0, 7); }
  function addMonths(monthStr, delta) {
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }
  function daysInMonth(monthStr) {
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  }
  function monthEndISO(monthStr) { return `${monthStr}-${pad2(daysInMonth(monthStr))}`; }
  function monthLabel(monthStr) {
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-PH', { month: 'long', year: 'numeric' });
  }
  function formatDate(dateStr) {
    if (!dateStr) return '—';
    const d = new Date(`${dateStr}T00:00:00`);
    return d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function formatDateTime(value) {
    if (!value) return '';
    return new Date(value).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function recentDate(daysAgo) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
    if (d.getMonth() !== now.getMonth()) return isoDate(new Date(now.getFullYear(), now.getMonth(), 1));
    return isoDate(d);
  }

  function profileName(id) {
    return state.profiles.find((p) => p.id === id)?.display_name || id || '—';
  }
  function isMomOrJames() { return state.me && ['mom', 'parent', 'admin'].includes(state.me.role); }
  function profileRole(id) { return state.profiles.find((p) => p.id === id)?.role || ''; }
  function isParentId(id) { return ['mom', 'parent'].includes(profileRole(id)); }
  function canSpend() { return state.me && ['mau', 'maku', 'james'].includes(state.me.id); }

  function showScreen(name) {
    $('gateScreen').classList.toggle('hidden', name !== 'gate');
    $('setupScreen').classList.toggle('hidden', name !== 'setup');
    $('loginScreen').classList.toggle('hidden', name !== 'login');
    $('appScreen').classList.toggle('hidden', name !== 'app');
  }

  function updateGateUI() {
    const installBtn = $('gateInstallBtn');
    if (!installBtn) return;
    installBtn.classList.toggle('hidden', !deferredInstallPrompt);
    $('gateIosSteps').classList.toggle('hidden', Boolean(deferredInstallPrompt) || !isIOS());
    $('gateAndroidSteps').classList.toggle('hidden', Boolean(deferredInstallPrompt) || isIOS());
  }

  document.addEventListener('gesturestart', (e) => e.preventDefault());

  async function init() {
    history.replaceState({ fbtNav: 0 }, '', location.href);
    registerServiceWorker();
    setupInstallPrompt();
    bindEvents();
    $('moneyDate').value = todayISO();
    $('spendDate').value = todayISO();
    $('monthInput').value = state.selectedMonth;
    renderLoginProfiles();
    if (!isStandalone()) {
      showScreen('gate');
      updateGateUI();
      return;
    }
    if (!configReady()) {
      $('configWarning').classList.remove('hidden');
      showScreen('login');
      return;
    }
    try {
      const status = await rpc('fbt_setup_status', {});
      state.profiles = status.profiles || [];
      renderLoginProfiles();
      if (!status.setup_done) {
        showScreen('setup');
        return;
      }
      if (state.token) {
        try {
          await loadState();
          showScreen('app');
          afterLogin();
          return;
        } catch (_) {
          localStorage.removeItem(TOKEN_KEY);
          state.token = '';
        }
      }
      showScreen('login');
    } catch (err) {
      showStatus(friendlyError(err), 'err');
      showScreen('login');
    }
  }

  function bindEvents() {
    $('setupForm').addEventListener('submit', handleSetup);
    $('loginForm').addEventListener('submit', handleLogin);
    $('pinCancelBtn').addEventListener('click', closePinModal);
    $('pinModal').addEventListener('click', (e) => { if (e.target === $('pinModal')) closePinModal(); });
    $('prevMonthBtn').addEventListener('click', () => setMonth(addMonths(state.selectedMonth, -1)));
    $('nextMonthBtn').addEventListener('click', () => setMonth(addMonths(state.selectedMonth, 1)));
    $('monthInput').addEventListener('change', (e) => setMonth(e.target.value || currentMonth()));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleRealtimeRefetch(); });
    window.addEventListener('focus', scheduleRealtimeRefetch);
    $('addMoneyForm').addEventListener('submit', handleAddMoney);
    $('addSpendingForm').addEventListener('submit', handleAddSpending);
    setupPullToRefresh();
    $('spendAmount').addEventListener('input', updateSpendBalancePreview);
    $('spendDate').addEventListener('change', updateSpendBalancePreview);
    $('proofFile').addEventListener('change', renderProofPreview);
    $('loadExamplesBtn').addEventListener('click', handleLoadExamples);
    $('summaryBtn').addEventListener('click', () => { $('summaryModal').classList.remove('hidden'); navOpen('overlay', 'summaryModal'); });
    $('summaryCloseBtn').addEventListener('click', () => closeOverlayById('summaryModal'));
    $('summaryModal').addEventListener('click', (e) => { if (e.target === $('summaryModal')) closeOverlayById('summaryModal'); });
    $('installBtn').addEventListener('click', handleInstallClick);
    $('gateInstallBtn').addEventListener('click', handleInstallClick);
    $('helpBtn').addEventListener('click', startTour);
    $('refreshBtn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Refreshing…';
      try {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update();
        }
      } catch (_) { /* reload anyway */ }
      window.location.reload();
    });
    $('tourNextBtn').addEventListener('click', () => {
      if (tourIndex >= tourSteps.length - 1) endTour();
      else { tourIndex += 1; showTourStep(); }
    });
    $('tourBackBtn').addEventListener('click', () => { if (tourIndex > 0) { tourIndex -= 1; showTourStep(); } });
    $('tourSkipBtn').addEventListener('click', endTour);
    window.addEventListener('resize', repositionTour);
    $('notifEnableBtn').addEventListener('click', handleNotifClick);
    $('notifLaterBtn').addEventListener('click', dismissNotifModal);
    $('plusBtn').addEventListener('click', handlePlusClick);
    $('plusMoneyBtn').addEventListener('click', () => { closeOverlayById('plusMenu'); togglePanel('money'); });
    $('plusSpendBtn').addEventListener('click', () => { closeOverlayById('plusMenu'); togglePanel('spend'); });
    $('moneyCloseBtn').addEventListener('click', collapsePanel);
    $('spendCloseBtn').addEventListener('click', collapsePanel);
    $('moneyModal').addEventListener('click', (e) => { if (e.target === $('moneyModal')) collapsePanel(); });
    $('spendModal').addEventListener('click', (e) => { if (e.target === $('spendModal')) collapsePanel(); });
    document.addEventListener('click', (e) => {
      if (!$('plusMenu').classList.contains('hidden') && !e.target.closest('.plus-wrap')) closeOverlayById('plusMenu');
    });
    $('tipsSeeAllBtn').addEventListener('click', openTipsOrSummary);
    $('tipsStrip').addEventListener('click', openTipsOrSummary);
    $('closeTipsBtn').addEventListener('click', () => closeOverlayById('tipsOverlay'));
    $('tipsOverlay').addEventListener('click', (e) => { if (e.target === $('tipsOverlay')) closeOverlayById('tipsOverlay'); });
    $('notifModal').addEventListener('click', (e) => { if (e.target === $('notifModal')) dismissNotifModal(); });
    $('closeProofBtn').addEventListener('click', closeProof);
    $('proofOverlay').addEventListener('click', (e) => { if (e.target === $('proofOverlay')) closeProof(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') navCloseTop(); });
    window.addEventListener('popstate', () => {
      if (state.suppressPop) { state.suppressPop = false; return; }
      navCloseTop(true);
    });
  }

  function setMonth(monthStr) {
    state.selectedMonth = monthStr;
    $('monthInput').value = monthStr;
    renderApp();
  }

  function renderLoginProfiles() {
    const wrap = $('loginProfiles');
    const order = { mom: 0, dad: 1, mau: 2, maku: 3, james: 4 };
    const profiles = (state.profiles.length ? [...state.profiles] : [
      { id: 'mom', display_name: 'Mom', role: 'mom' },
      { id: 'dad', display_name: 'Dad', role: 'parent' },
      { id: 'mau', display_name: 'Mau', role: 'sibling' },
      { id: 'maku', display_name: 'Maku', role: 'sibling' },
      { id: 'james', display_name: 'James', role: 'admin' }
    ]).sort((a, b) => (order[a.id] ?? 99) - (order[b.id] ?? 99));
    const initials = { mom: 'Mo', dad: 'Da', mau: 'Mu', maku: 'Mk', james: 'Ja' };
    wrap.innerHTML = profiles.map((p) => `
      <button type="button" class="profile-btn ${state.selectedLoginProfile === p.id ? 'active' : ''}" data-profile="${escapeHtml(p.id)}" role="radio" aria-checked="${state.selectedLoginProfile === p.id}">
        <span class="avatar">${escapeHtml(initials[p.id] || p.display_name.slice(0, 2))}</span>
        <span class="profile-name">${escapeHtml(p.display_name)}</span>
        <span class="chev">›</span>
      </button>`).join('');
    wrap.querySelectorAll('button[data-profile]').forEach((btn) => {
      btn.addEventListener('click', () => openPinModal(btn.dataset.profile));
    });
  }

  function openPinModal(profileId) {
    state.selectedLoginProfile = profileId;
    renderLoginProfiles();
    const profile = (state.profiles || []).find((p) => p.id === profileId);
    $('pinModalTitle').textContent = profile ? profile.display_name : 'Log in';
    $('loginPin').value = '';
    $('pinError').classList.add('hidden');
    $('pinModal').classList.remove('hidden');
    navOpen('overlay', 'pinModal');
    setTimeout(() => $('loginPin').focus(), 50);
  }

  function closePinModalDirect() {
    $('pinModal').classList.add('hidden');
    $('loginPin').value = '';
    state.selectedLoginProfile = '';
    renderLoginProfiles();
  }

  function closePinModal() {
    if ($('pinModal').classList.contains('hidden')) return;
    if (!navSyncClosed('overlay', 'pinModal')) closePinModalDirect();
  }

  async function handleSetup(e) {
    e.preventDefault();
    const pins = {
      p_mom_pin: $('setupMomPin').value.trim(),
      p_mau_pin: $('setupMauPin').value.trim(),
      p_maku_pin: $('setupMakuPin').value.trim(),
      p_james_pin: $('setupJamesPin').value.trim()
    };
    if (Object.values(pins).some((pin) => !/^[0-9]{4,8}$/.test(pin))) {
      showStatus('Each PIN must be 4–8 digits.', 'err');
      return;
    }
    try {
      const status = await rpc('fbt_setup_pins', pins);
      state.profiles = status.profiles || state.profiles;
      renderLoginProfiles();
      showStatus('PINs saved. Starting budget is ready. Log in as Mom or James to load examples.');
      showScreen('login');
    } catch (err) {
      showStatus(friendlyError(err), 'err');
    }
  }

  async function handleLogin(e) {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Checking…';
    try {
      const result = await rpc('fbt_login', { p_profile_id: state.selectedLoginProfile, p_pin: $('loginPin').value.trim() });
      state.token = result.token;
      localStorage.setItem(TOKEN_KEY, state.token);
      closePinModal();
      await loadState();
      showScreen('app');
      afterLogin();
      showStatus(`Welcome, ${state.me.display_name}.`);
    } catch (err) {
      const box = $('pinError');
      box.textContent = friendlyError(err);
      box.classList.remove('hidden');
      $('loginPin').value = '';
      $('loginPin').focus();
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Log in';
    }
  }

  // No logout button: one person per phone stays logged in. This only
  // runs internally if the saved session becomes invalid.
  function clearSession() {
    stopPolling();
    stopRealtime();
    state.token = '';
    state.me = null;
    state.proofCache = {};
    localStorage.removeItem(TOKEN_KEY);
    closeProof();
    closeOverlayById('tourOverlay');
    closeOverlayById('tipsOverlay');
    closeOverlayById('plusMenu');
    collapsePanel();
    updateNotifUI();
    showScreen('login');
  }

  function applyState(data) {
    state.me = data.me;
    state.profiles = data.profiles || [];
    state.entries = data.entries || [];
    state.comments = data.comments || [];
    state.reads = data.reads || [];
    renderApp();
  }

  async function loadState() {
    const data = await rpc('fbt_get_state', { p_token: state.token });
    applyState(data);
    scheduleProofPrefetch();
  }

  /* ---------------- PWA install + notifications ---------------- */

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // A new service worker took over: reload so HTML/CSS/JS match.
      // Guard only against reload loops (30s), not against later updates
      // in the same session.
      if (!hadController) return;
      const last = Number(sessionStorage.getItem('fbt_sw_reloaded_at') || 0);
      if (Date.now() - last < 30000) return;
      sessionStorage.setItem('fbt_sw_reloaded_at', String(Date.now()));
      location.reload();
    });
    navigator.serviceWorker.register('sw.js')
      .then((registration) => {
        state.swRegistration = registration;
        registration.update().catch(() => null);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') registration.update().catch(() => null);
        });
      })
      .catch(() => null);
  }

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }

  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function updateInstallButton() {
    const btn = $('installBtn');
    if (!btn) return;
    const show = !isStandalone() && (deferredInstallPrompt || isIOS());
    btn.classList.toggle('hidden', !show);
  }

  function setupInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallButton();
      updateGateUI();
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      updateInstallButton();
      updateGateUI();
      showStatus('App installed. Open Budget Tracker from your home screen.');
    });
    updateInstallButton();
    updateGateUI();
  }

  async function handleInstallClick() {
    if (deferredInstallPrompt) {
      const promptEvent = deferredInstallPrompt;
      deferredInstallPrompt = null;
      updateInstallButton();
      try {
        await promptEvent.prompt();
        await promptEvent.userChoice;
      } catch (_) { /* user dismissed */ }
      return;
    }
    if (isIOS()) {
      showStatus('On iPhone/iPad: tap Share, then “Add to Home Screen” to install.');
    }
  }

  function vapidConfigured() {
    return VAPID_PUBLIC_KEY.length > 20 && !VAPID_PUBLIC_KEY.includes('__VAPID');
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function notifNecessaryText() {
    if (isParentId(state.me?.id)) return 'Notifications are necessary so you know right away when Mau or Maku posts new spending.';
    if (state.me?.role === 'admin') return 'Notifications are necessary for replies, money added, and new spending alerts.';
    return 'Notifications are necessary so you know right away when Mom or Dad replies or money is added.';
  }

  function showNotifModal(text, canEnable) {
    $('notifModalText').textContent = text;
    $('notifEnableBtn').classList.toggle('hidden', !canEnable);
    $('notifLaterBtn').textContent = canEnable ? 'Later' : 'OK';
    $('notifModal').classList.remove('hidden');
    navOpen('overlay', 'notifModal');
  }

  function dismissNotifModal() {
    state.notifDismissed = true;
    closeOverlayById('notifModal');
    if (state.tourPending) setTimeout(maybeStartTour, 350);
  }

  async function currentPushSubscription() {
    try {
      const reg = state.swRegistration ||
        (navigator.serviceWorker ? await navigator.serviceWorker.ready : null);
      if (!reg || !reg.pushManager) return null;
      return await reg.pushManager.getSubscription();
    } catch (_) {
      return null;
    }
  }

  // Notifications are necessary: whenever they are off, blocked, or
  // unsupported, remind with a popup on every login / app open until
  // they are on. "Later" only dismisses it for this session.
  async function updateNotifUI() {
    if (!state.me) {
      closeOverlayById('notifModal');
      return;
    }
    if (state.notifDismissed) return;
    if (!('Notification' in window) || !('PushManager' in window)) {
      showNotifModal('This device cannot receive push notifications. Alerts will show while the app is open.', false);
      return;
    }
    if (Notification.permission === 'denied') {
      showNotifModal('Notifications are blocked. Allow them in your browser site settings, then reopen the app.', false);
      return;
    }
    if (Notification.permission === 'granted') {
      const sub = await currentPushSubscription();
      if (sub) {
        closeOverlayById('notifModal');
        if (state.tourPending) setTimeout(maybeStartTour, 350);
      } else {
        showNotifModal(notifNecessaryText(), true);
      }
      return;
    }
    showNotifModal(notifNecessaryText(), true);
  }

  async function subscribeToPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    if (!vapidConfigured()) return false;
    const reg = state.swRegistration || await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }
    const json = sub.toJSON();
    await rpc('fbt_save_push_sub', {
      p_token: state.token,
      p_endpoint: json.endpoint,
      p_p256dh: (json.keys && json.keys.p256dh) || '',
      p_auth: (json.keys && json.keys.auth) || ''
    });
    return true;
  }

  async function handleNotifClick() {
    try {
      if (!('Notification' in window)) {
        await updateNotifUI();
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        await updateNotifUI();
        return;
      }
      const ok = await subscribeToPush();
      if (ok) showStatus('Notifications are on for this device.');
      await updateNotifUI();
    } catch (err) {
      showStatus(`Could not turn on notifications. ${friendlyError(err)}`, 'err');
    }
  }

  function afterLogin() {
    startPolling();
    startRealtime();
    state.notifDismissed = false;
    // If permission was already granted, refresh the saved subscription
    // (endpoints can rotate), then show the reminder popup if still off.
    if ('Notification' in window && Notification.permission === 'granted') {
      subscribeToPush().then(() => updateNotifUI()).catch(() => updateNotifUI());
    } else {
      setTimeout(() => updateNotifUI(), 600);
    }
    setTimeout(maybeStartTour, 1100);
  }

  /* ---------------- First-login tutorial ---------------- */
  let tourIndex = 0;
  let tourSteps = [];

  function tourDoneKey() {
    return 'fbt_tour_done_' + (state.me ? state.me.id : '');
  }

  function maybeStartTour() {
    if (!state.me) return;
    if (localStorage.getItem(tourDoneKey())) return;
    if (!$('notifModal').classList.contains('hidden')) {
      state.tourPending = true;
      return;
    }
    startTour();
  }

  function buildTourSteps() {
    const parent = isMomOrJames();
    const spender = canSpend();
    const both = parent && spender;
    const steps = [
      { sel: '.month-controls', title: 'Welcome! Month & summary', text: 'Change the month with the arrows. Tap the chart icon to see the month summary — spending by person and by category.' },
      { sel: '.amount-row', title: 'Remaining budget', text: parent ? 'This is the family money left. Under it: money sent, money spent, and how many entries are waiting for review.' : 'This is the family money left. Under it: money sent by Mom and Dad, and how much you spent.' },
      { sel: '#plusBtn', title: 'The + button', text: both ? 'Tap + to add money or post spending.' : parent ? 'Tap + whenever you send budget money. The balance goes up right away.' : 'Tap + to post spending. Add the amount, category, a short explanation, and a proof photo.' },
      { sel: '.entries-card', title: 'Spending list', text: `Every entry is here. Scroll inside the list, and tap an entry to open it. ${parent ? 'Entries you already reviewed say Reviewed by you under the amount.' : 'Entries Mom or Dad already reviewed say Reviewed by Mom or Reviewed by Dad under the amount.'} Let me show you:` }
    ];
    const hasSpent = computeMonthData().monthEntries.some((e) => e.kind === 'spent' && !e.voided_at);
    if (hasSpent) {
      steps.push(
        { sel: ['.proof-carousel', '.proof-img', '.detail-grid'], proof: true, title: 'Proof photos & video', text: 'These are the proof photos or video for the spend — a receipt, item photo, payment screenshot, or fare ticket. Swipe sideways if there are several. Tap a photo to zoom in, tap again to shrink it back.' },
        { sel: '.detail-grid', proof: true, title: 'Explanation & details', text: `Above these boxes is the explanation of what the money was for. The boxes show the amount, date, category, and proof type. Under them is the review status${parent ? ' — opening this entry already marked it Reviewed by you' : ' and who reviewed it'}.` },
        { sel: '.comments', proof: true, title: 'Replies', text: parent ? 'Replies between you and the spender appear here, newest at the bottom.' : 'Replies from Mom or Dad appear here. You can answer them below.' },
        { sel: ['.chips', '.reply-box'], proof: true, title: 'Reply & Send', text: parent ? 'Tap a quick reply to send it right away, or type your own and tap Send (or press Enter). The spender gets a notification.' : 'Tap a quick reply to send it right away, or type your own and tap Send (or press Enter). Mom and Dad get a notification.' },
        { sel: '#closeProofBtn', proof: true, title: 'Close', text: 'Tap Close — or press your phone’s Back button — to return to the spending list.' }
      );
    }
    steps.push({ sel: '.tips-strip-wrap', title: 'Budget Tips', text: 'Swipe these tips sideways. Tap one to see all the tips for this month. That’s everything!' });
    return steps;
  }

  function startTour() {
    if (!state.me) return;
    tourSteps = buildTourSteps();
    tourIndex = 0;
    document.body.classList.add('tour-lock');
    $('tourOverlay').classList.remove('hidden');
    navOpen('overlay', 'tourOverlay');
    showTourStep();
  }

  function endTour() {
    if (state.me) localStorage.setItem(tourDoneKey(), '1');
    state.tourPending = false;
    document.body.classList.remove('tour-lock');
    if (state.openEntryId) closeProof();
    state.tourProof = false;
    closeOverlayById('tourOverlay');
  }

  function tourTarget(step) {
    const sels = Array.isArray(step.sel) ? step.sel : [step.sel];
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  async function showTourStep() {
    const step = tourSteps[tourIndex];
    if (!step) { endTour(); return; }
    // Keep the proof window open only on proof steps. During the tour the
    // proof window gets no history entry of its own, so Back closes the tour.
    if (step.proof && !state.openEntryId) {
      const first = computeMonthData().monthEntries.find((e) => e.kind === 'spent' && !e.voided_at);
      if (first) {
        state.tourProof = true;
        await openProof(first.id);
      }
    } else if (!step.proof && state.openEntryId) {
      closeProof();
      state.tourProof = false;
    }
    const el = tourTarget(step);
    if (!el) {
      tourIndex += 1;
      if (tourIndex < tourSteps.length) showTourStep();
      else endTour();
      return;
    }
    $('tourStep').textContent = `${tourIndex + 1} of ${tourSteps.length}`;
    $('tourTitle').textContent = step.title;
    $('tourText').textContent = step.text;
    $('tourBackBtn').classList.toggle('hidden', tourIndex === 0);
    $('tourNextBtn').textContent = tourIndex === tourSteps.length - 1 ? 'Done' : 'Next';
    // Only scroll when the target is off-screen (proof-sheet steps). The
    // main screen fits the viewport, and scrollIntoView there can shift
    // the locked page and leave the ring misaligned.
    const r0 = el.getBoundingClientRect();
    if (r0.top < 0 || r0.bottom > window.innerHeight) {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
    requestAnimationFrame(() => requestAnimationFrame(() => positionTour(el)));
    const idx = tourIndex;
    setTimeout(() => { if (tourIndex === idx) positionTour(el); }, 300);
    setTimeout(() => { if (tourIndex === idx) positionTour(el); }, 650);
  }

  function positionTour(el) {
    if ($('tourOverlay').classList.contains('hidden')) return;
    const r = el.getBoundingClientRect();
    const ring = $('tourRing');
    if (!ring.dataset.placed) { ring.style.transition = 'none'; ring.dataset.placed = '1'; requestAnimationFrame(() => { ring.style.transition = ''; }); }
    const pad = 6;
    ring.style.left = `${r.left - pad}px`;
    ring.style.top = `${r.top - pad}px`;
    ring.style.width = `${r.width + pad * 2}px`;
    ring.style.height = `${r.height + pad * 2}px`;
    const card = $('tourCard');
    const cardH = card.offsetHeight || 200;
    let top = r.bottom + 14;
    if (top + cardH > window.innerHeight - 12) top = r.top - cardH - 14;
    top = Math.max(12, Math.min(top, window.innerHeight - cardH - 12));
    card.style.top = `${top}px`;
  }

  function repositionTour() {
    if ($('tourOverlay').classList.contains('hidden')) return;
    const step = tourSteps[tourIndex];
    if (!step) return;
    const el = tourTarget(step);
    if (el) positionTour(el);
  }

  function profileIdsExceptMe() {
    const ids = state.profiles.length ? state.profiles.map((p) => p.id) : FALLBACK_PROFILE_IDS;
    return ids.filter((id) => id !== state.me?.id);
  }

  function excerpt(text) {
    const t = String(text || '').trim();
    return t.length > 90 ? `${t.slice(0, 87)}…` : t;
  }

  // Fire-and-forget Web Push via the send-push Edge Function.
  function sendPush({ recipients, title, body }) {
    try {
      if (!configReady() || !state.token || !PUSH_FUNCTION_URL) return;
      const clean = [...new Set((recipients || []).filter((id) => id && id !== state.me?.id))];
      if (!clean.length) return;
      fetch(PUSH_FUNCTION_URL, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          token: state.token,
          recipients: clean,
          title,
          body,
          url: new URL('./', window.location.href).href
        })
      }).catch(() => null);
    } catch (_) { /* push must never block the main action */ }
  }

  function ts(value) {
    const n = Date.parse(value || '');
    return Number.isFinite(n) ? n : 0;
  }

  function loadMarkers(profileId) {
    try {
      const raw = localStorage.getItem(MARKERS_PREFIX + profileId);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function saveMarkers(profileId, markers) {
    try {
      localStorage.setItem(MARKERS_PREFIX + profileId, JSON.stringify(markers));
    } catch (_) { /* storage unavailable */ }
  }

  function computeMarkers(entries, comments) {
    let moneyAt = 0;
    let spendingAt = 0;
    let commentAt = 0;
    (entries || []).forEach((e) => {
      const t = ts(e.created_at);
      if (e.kind === 'sent') moneyAt = Math.max(moneyAt, t);
      if (e.kind === 'spent') spendingAt = Math.max(spendingAt, t);
    });
    (comments || []).forEach((c) => {
      commentAt = Math.max(commentAt, ts(c.created_at));
    });
    return { moneyAt, spendingAt, commentAt };
  }

  async function showLocalNotification(title, body, tag) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const options = {
        body,
        icon: 'icon-192.png',
        badge: 'icon-192.png',
        tag,
        data: { url: new URL('./', window.location.href).href }
      };
      const reg = state.swRegistration ||
        (navigator.serviceWorker ? await navigator.serviceWorker.ready.catch(() => null) : null);
      if (reg && reg.showNotification) {
        await reg.showNotification(title, options);
        return;
      }
      const n = new Notification(title, options);
      n.onclick = () => { window.focus(); n.close(); };
    } catch (_) { /* notifications are best-effort */ }
  }

  function notifyNewItems(markers, entries, comments) {
    const me = state.me;
    if (!me || !markers) return;
    const entryById = new Map(entries.map((e) => [e.id, e]));

    entries
      .filter((e) => e.kind === 'sent' && !e.is_example && e.actor_id !== me.id && ts(e.created_at) > markers.moneyAt)
      .forEach((e) => {
        showLocalNotification(
          'Money added to budget',
          `${profileName(e.actor_id)} added ${fmtPeso(e.amount_centavos)} to the budget.`,
          `money-${e.id}`
        );
      });

    if (isParentId(me.id)) {
      entries
        .filter((e) => e.kind === 'spent' && !e.is_example && e.actor_id !== me.id && !e.voided_at && ts(e.created_at) > markers.spendingAt)
        .forEach((e) => {
          showLocalNotification(
            'New spending to review',
            `${profileName(e.actor_id)} posted ${fmtPeso(e.amount_centavos)} · ${e.category || 'Other'}`,
            `spend-${e.id}`
          );
        });
    }

    comments
      .filter((c) => c.author_id !== me.id && ts(c.created_at) > markers.commentAt)
      .forEach((c) => {
        const entry = entryById.get(c.entry_id);
        if (!entry || entry.is_example) return;
        if (isParentId(c.author_id) && (entry.actor_id === me.id || me.id === 'james')) {
          showLocalNotification(`${profileName(c.author_id)} replied`, excerpt(c.body), `comment-${c.id}`);
        } else if (c.author_id === 'james' && entry.actor_id === me.id) {
          showLocalNotification('James replied', excerpt(c.body), `comment-${c.id}`);
        } else if (isParentId(me.id)) {
          showLocalNotification('New reply', `${profileName(c.author_id)}: ${excerpt(c.body)}`, `comment-${c.id}`);
        }
      });
  }

  async function pollOnce() {
    if (!state.token || !state.me) return;
    let data;
    try {
      data = await rpc('fbt_get_state', { p_token: state.token });
    } catch (err) {
      if (String(err?.message || '').includes('invalid session')) {
        stopPolling();
        clearSession();
      }
      return;
    }
    const entries = data.entries || [];
    const comments = data.comments || [];
    const markers = loadMarkers(state.me.id);
    saveMarkers(state.me.id, computeMarkers(entries, comments));
    applyState(data);
    if (markers) notifyNewItems(markers, entries, comments);
    // Keep an open proof sheet fresh, unless a reply is being typed.
    if (state.openEntryId && !state.sendingReply) {
      const entry = state.entries.find((e) => e.id === state.openEntryId);
      if (entry && state.proofCache[entry.id]) {
        const draft = $('replyText')?.value || '';
        const hadFocus = document.activeElement === $('replyText');
        renderProof(entry, state.proofCache[entry.id]);
        if (draft) {
          $('replyText').value = draft;
          if (hadFocus) $('replyText').focus();
        }
      }
    }
  }

  function startPolling() {
    stopPolling();
    if (!state.me) return;
    // First run on this device/profile: remember what exists, notify nothing.
    if (!loadMarkers(state.me.id)) {
      saveMarkers(state.me.id, computeMarkers(state.entries, state.comments));
    }
    pollTimer = window.setInterval(pollOnce, NOTIFY_POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  /* Live updates over Supabase Realtime (websocket). The database sends a
     tiny "change" ping on a public broadcast channel whenever entries or
     comments change; the app then refetches through the secure RPCs.
     The 30s poll stays as a fallback if the socket drops. */
  let rtSocket = null;
  let rtHeartbeat = null;
  let rtReconnectTimer = null;
  let rtRefetchTimer = null;
  let rtLastRefetch = 0;
  let rtBackoff = 2000;
  let rtWanted = false;

  function setLiveBadge(on) {
    const el = $('liveBadge');
    if (!el) return;
    el.classList.toggle('off', !on);
    el.textContent = on ? '● Live' : '● Reconnecting';
  }

  function startRealtime() {
    if (rtWanted) return;
    rtWanted = true;
    connectRealtime();
  }

  function stopRealtime() {
    rtWanted = false;
    clearInterval(rtHeartbeat);
    clearTimeout(rtReconnectTimer);
    clearTimeout(rtRefetchTimer);
    if (rtSocket) {
      try { rtSocket.close(); } catch (_) { /* already closed */ }
      rtSocket = null;
    }
    setLiveBadge(false);
  }

  function connectRealtime() {
    if (!rtWanted) return;
    const url = SUPABASE_URL.replace(/^http/, 'ws') +
      '/realtime/v1/websocket?apikey=' + encodeURIComponent(SUPABASE_ANON_KEY) + '&vsn=1.0.0';
    try {
      rtSocket = new WebSocket(url);
    } catch (_) {
      scheduleRtReconnect();
      return;
    }
    rtSocket.onopen = () => {
      rtBackoff = 2000;
      setLiveBadge(true);
      rtSocket.send(JSON.stringify({
        topic: 'realtime:fbt-live',
        event: 'phx_join',
        payload: { config: { broadcast: { self: false } } },
        ref: '1'
      }));
      clearInterval(rtHeartbeat);
      rtHeartbeat = setInterval(() => {
        if (rtSocket && rtSocket.readyState === WebSocket.OPEN) {
          rtSocket.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(Date.now()) }));
        }
      }, 25000);
    };
    rtSocket.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (msg.event === 'broadcast' && msg.payload && msg.payload.event === 'change') {
        scheduleRealtimeRefetch();
      }
    };
    rtSocket.onclose = () => {
      setLiveBadge(false);
      clearInterval(rtHeartbeat);
      scheduleRtReconnect();
    };
    rtSocket.onerror = () => {
      try { rtSocket.close(); } catch (_) { /* already closed */ }
    };
  }

  function scheduleRtReconnect() {
    if (!rtWanted) return;
    clearTimeout(rtReconnectTimer);
    rtReconnectTimer = setTimeout(connectRealtime, rtBackoff);
    rtBackoff = Math.min(rtBackoff * 2, 30000);
  }

  function scheduleRealtimeRefetch() {
    if (!state.token || !state.me) return;
    const wait = Math.max(600, 2000 - (Date.now() - rtLastRefetch));
    clearTimeout(rtRefetchTimer);
    rtRefetchTimer = setTimeout(() => {
      rtLastRefetch = Date.now();
      pollOnce();
    }, wait);
  }

  function computeMonthData() {
    const month = state.selectedMonth;
    const end = monthEndISO(month);
    const entries = [...state.entries].sort((a, b) => String(b.entry_date).localeCompare(String(a.entry_date)) || String(b.created_at).localeCompare(String(a.created_at)));
    const active = entries.filter((e) => !e.voided_at);
    const sentCum = active.filter((e) => e.kind === 'sent' && e.entry_date <= end).reduce((s, e) => s + e.amount_centavos, 0);
    const spentCum = active.filter((e) => e.kind === 'spent' && e.entry_date <= end).reduce((s, e) => s + e.amount_centavos, 0);
    const monthEntries = entries.filter((e) => monthOf(e.entry_date) === month);
    const monthActive = monthEntries.filter((e) => !e.voided_at);
    const sentMonth = monthActive.filter((e) => e.kind === 'sent').reduce((s, e) => s + e.amount_centavos, 0);
    const spentMonthEntries = monthActive.filter((e) => e.kind === 'spent');
    const spentMonth = spentMonthEntries.reduce((s, e) => s + e.amount_centavos, 0);
    const unreviewed = monthEntries.filter((e) => e.kind === 'spent' && !e.voided_at && !e.reviewed_at).length;
    return {
      month, end, entries, monthEntries, monthActive, spentMonthEntries,
      sentCum, spentCum, remaining: sentCum - spentCum, sentMonth, spentMonth, unreviewed,
      hasExamples: entries.some((e) => e.is_example)
    };
  }

  /* Back-button navigation: every overlay/panel pushes a history entry,
     so Android/browser Back closes it instead of exiting the app. */
  function navOpen(kind, id) {
    const top = state.navStack[state.navStack.length - 1];
    if (top && top.kind === kind && top.id === id) return;
    state.navStack.push({ kind, id });
    history.pushState({ fbtNav: state.navStack.length }, '', location.href);
  }

  function hideNavTarget(top) {
    if (top.id === 'moneyModal' || top.id === 'spendModal') {
      state.openPanel = null;
      $(top.id).classList.add('hidden');
      renderApp();
      return;
    }
    if (top.id === 'proofOverlay') {
      state.openEntryId = null;
      $('proofOverlay').classList.add('hidden');
      return;
    }
    if (top.id === 'pinModal') {
      closePinModalDirect();
      return;
    }
    if (top.id === 'notifModal') {
      state.notifDismissed = true;
      if (state.tourPending) setTimeout(maybeStartTour, 350);
    }
    if (top.id === 'tourOverlay') {
      if (state.me) localStorage.setItem(tourDoneKey(), '1');
      document.body.classList.remove('tour-lock');
      if (state.openEntryId) closeProof();
      state.tourProof = false;
    }
    $(top.id).classList.add('hidden');
    if (top.id === 'plusMenu') renderApp();
  }

  function navCloseTop(fromPop = false) {
    const top = state.navStack.pop();
    if (!top) return false;
    hideNavTarget(top);
    if (!fromPop && history.state && history.state.fbtNav) {
      state.suppressPop = true;
      history.back();
    }
    return true;
  }

  function navSyncClosed(kind, id) {
    const idx = state.navStack.findIndex((n) => n.kind === kind && n.id === id);
    if (idx === -1) return false;
    if (idx === state.navStack.length - 1) navCloseTop();
    else state.navStack.splice(idx, 1);
    return true;
  }

  function closeOverlayById(id) {
    if (!navSyncClosed('overlay', id)) $(id).classList.add('hidden');
  }

  function panelModalId(panel) {
    return panel === 'money' ? 'moneyModal' : 'spendModal';
  }

  function collapsePanel() {
    if (!state.openPanel) return;
    const id = panelModalId(state.openPanel);
    if (!navSyncClosed('overlay', id)) {
      state.openPanel = null;
      $(id).classList.add('hidden');
    }
  }

  function handlePlusClick() {
    if (state.selectedMonth < currentMonth()) return;
    if (state.openPanel) {
      collapsePanel();
      renderApp();
      return;
    }
    if (!$('plusMenu').classList.contains('hidden')) {
      closeOverlayById('plusMenu');
      renderApp();
      return;
    }
    if (isMomOrJames() && canSpend()) {
      $('plusMenu').classList.remove('hidden');
      navOpen('overlay', 'plusMenu');
      renderApp();
      return;
    }
    togglePanel(isMomOrJames() ? 'money' : 'spend');
  }

  function togglePanel(panel) {
    if (state.openPanel === panel) {
      collapsePanel();
      renderApp();
      return;
    }
    state.openPanel = panel;
    $(panelModalId(panel)).classList.remove('hidden');
    navOpen('overlay', panelModalId(panel));
    renderApp();
    setTimeout(() => $(panel === 'money' ? 'moneyAmount' : 'spendAmount').focus(), 60);
  }

  function actorLabel(id) {
    return state.me && id === state.me.id ? 'you' : profileName(id);
  }

  function renderApp() {
    if (!state.me) return;
    const data = computeMonthData();
    $('remainingBudget').textContent = fmtPeso(data.remaining);
    $('sentTotal').textContent = '+' + fmtPeso(data.sentCum);
    const siblingView = canSpend() && !isMomOrJames();
    if (siblingView) {
      const ownSpent = data.spentMonthEntries.filter((e) => e.actor_id === state.me.id).reduce((a, e) => a + e.amount_centavos, 0);
      $('spentLabel').textContent = 'You spent';
      $('spentTotal').textContent = '-' + fmtPeso(ownSpent);
    } else {
      $('spentLabel').textContent = 'Money spent';
      $('spentTotal').textContent = '-' + fmtPeso(data.spentCum);
      $('unreviewedLabel').textContent = 'Waiting review';
      $('unreviewedCount').textContent = String(data.unreviewed);
    }
    $('unreviewedItem').classList.toggle('hidden', siblingView);
    document.querySelector('.summary-grid').classList.toggle('two', siblingView);
    const plusWrapEl = document.querySelector('.plus-wrap');
    const entriesCardEl = document.querySelector('.entries-card');
    if (canSpend()) {
      entriesCardEl.appendChild(plusWrapEl);
      entriesCardEl.classList.add('plus-notch');
    } else {
      document.querySelector('.amount-row').appendChild(plusWrapEl);
      entriesCardEl.classList.remove('plus-notch');
    }
    $('monthInput').value = state.selectedMonth;
    const monthFinished = state.selectedMonth < currentMonth();
    $('plusBtn').disabled = monthFinished;
    $('plusBtn').classList.toggle('open', Boolean(state.openPanel) || !$('plusMenu').classList.contains('hidden'));
    $('plusBtn').setAttribute('aria-label', isMomOrJames() && canSpend() ? 'Add' : isMomOrJames() ? 'Add money' : 'Post spending');
    $('plusMoneyBtn').classList.toggle('hidden', !isMomOrJames());
    $('plusSpendBtn').classList.toggle('hidden', !canSpend());

    renderSummaries(data);
    renderTips(data);
    repositionTour();
    renderEntries(data);
    $('summaryTitle').textContent = `${monthLabel(data.month)} summary`;
  }

  function renderSummaries(data) {
    const byPerson = {};
    const byCategory = {};
    data.spentMonthEntries.forEach((e) => {
      byPerson[e.actor_id] = (byPerson[e.actor_id] || 0) + e.amount_centavos;
      byCategory[e.category || 'Other'] = (byCategory[e.category || 'Other'] || 0) + e.amount_centavos;
    });
    const personRows = ['mau', 'maku', 'james'].filter((id) => byPerson[id])
      .map((id) => `<div class="mini-row"><span>${state.me && id === state.me.id ? 'You spent' : `${escapeHtml(profileName(id))} spent`}</span><strong>${fmtPeso(byPerson[id])}</strong></div>`).join('')
      || '<div class="empty">No spending yet.</div>';
    const sentBy = {};
    data.monthEntries.filter((e) => e.kind === 'sent' && !e.voided_at).forEach((e) => {
      sentBy[e.actor_id] = (sentBy[e.actor_id] || 0) + e.amount_centavos;
    });
    const sentTotal = Object.values(sentBy).reduce((a, b) => a + b, 0);
    const sentRows = ['mom', 'dad', 'james'].filter((id) => sentBy[id])
      .map((id) => `<div class="mini-row"><span>${escapeHtml(profileName(id))} sent</span><strong>${fmtPeso(sentBy[id])}</strong></div>`).join('')
      + `<div class="mini-row"><span><strong>Combined budget sent</strong></span><strong>${fmtPeso(sentTotal)}</strong></div>`;
    $('personSummary').innerHTML = sentRows + personRows;
    const catRows = Object.entries(byCategory).sort((a, b) => b[1] - a[1])
      .map(([cat, amt]) => `<div class="mini-row"><span>${escapeHtml(cat)}</span><strong>${fmtPeso(amt)}</strong></div>`).join('');
    $('categorySummary').innerHTML = catRows || '<div class="empty">No spending yet.</div>';
  }

  function commentsFor(entryId) {
    return state.comments.filter((c) => c.entry_id === entryId).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }

  function hasNewReply(entry) {
    if (!state.me) return false;
    const read = state.reads.find((r) => r.entry_id === entry.id)?.last_read_at;
    return commentsFor(entry.id).some((c) => c.author_id !== state.me.id && (!read || new Date(c.created_at) > new Date(read)));
  }

  function entryFlags(entry) {
    // Reviewed entries are shown faded instead of badged. Only the
    // actionable "New reply" flag remains.
    if (entry.kind === 'spent' && hasNewReply(entry)) {
      return '<div class="badges"><span class="badge new">New reply</span></div>';
    }
    return '';
  }

  function renderEntries(data) {
    const list = $('entriesList');
    const rows = data.monthEntries.filter((e) => !e.voided_at);
    if (!rows.length) {
      list.innerHTML = `<div class="empty">${canSpend() && !isMomOrJames() ? 'No entries yet. Tap + to post your first spending.' : 'No entries yet.'}</div>`;
      return;
    }
    list.innerHTML = rows.map((e) => {
      if (e.kind === 'sent') {
        return `<article class="entry sent">
          <div class="entry-main"><div><div class="entry-title">${state.me && e.actor_id === state.me.id ? 'You sent money' : `Money sent by ${escapeHtml(profileName(e.actor_id))}`}</div>
          <div class="entry-meta">${escapeHtml(formatDate(e.entry_date))}${e.explanation && !/^Money sent by (Mom|Dad)$/.test(e.explanation.trim()) ? ' · ' + escapeHtml(e.explanation) : ''}</div></div>
          <div class="entry-side"><div class="entry-amount sent">+${fmtPeso(e.amount_centavos)}</div></div></div></article>`;
      }
      const replyCount = commentsFor(e.id).length;
      return `<button type="button" class="entry${e.reviewed_at ? ' reviewed' : ''}" data-entry="${e.id}">
        <div class="entry-main"><div><div class="entry-title">${state.me && e.actor_id === state.me.id ? 'You' : escapeHtml(profileName(e.actor_id))} · ${escapeHtml(e.category || 'Other')}</div>
        <div class="entry-meta">${escapeHtml(formatDate(e.entry_date))} · ${escapeHtml(e.proof_type || 'Proof')}${replyCount ? ` · ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'}` : ''}<br>${escapeHtml(e.explanation || '')}</div></div>
        <div class="entry-side"><div class="entry-amount spent">-${fmtPeso(e.amount_centavos)}</div>${e.reviewed_at ? `<div class="entry-reviewed">✓ Reviewed by ${escapeHtml(actorLabel(e.reviewed_by))}</div>` : ''}</div></div>
        ${entryFlags(e)}</button>`;
    }).join('');
    list.querySelectorAll('button[data-entry]').forEach((btn) => {
      btn.addEventListener('click', () => openProof(btn.dataset.entry));
    });
  }

  async function openProof(entryId) {
    const entry = state.entries.find((e) => e.id === entryId);
    if (!entry) return;
    state.openEntryId = entryId;
    $('proofOverlay').classList.remove('hidden');
    if (!state.tourProof) navOpen('overlay', 'proofOverlay');
    $('proofBody').innerHTML = '<div class="empty proof-loading"><span class="spinner"></span>Loading proof…</div>';
    try {
      const proof = await fetchProof(entryId);
      rpc('fbt_mark_read', { p_token: state.token, p_entry_id: entryId }).catch(() => null);
      const nowIso = new Date().toISOString();
      const existing = state.reads.find((r) => r.entry_id === entryId);
      if (existing) existing.last_read_at = nowIso;
      else state.reads.push({ entry_id: entryId, profile_id: state.me.id, last_read_at: nowIso });
      if (state.openEntryId !== entryId) return;
      renderProof(entry, proof);
      renderEntries(computeMonthData());
    } catch (err) {
      if (state.openEntryId !== entryId) return;
      $('proofBody').innerHTML = `<div class="empty">${escapeHtml(friendlyError(err))}<br><button type="button" class="primary proof-retry">Try again</button></div>`;
      const retry = $('proofBody').querySelector('.proof-retry');
      if (retry) retry.addEventListener('click', () => openProof(entryId));
    }
  }

  // Fetch proof media for an entry: legacy base64 image, or signed URLs
  // for storage photos/videos. Cached (signed URLs refreshed after 50 min).
  async function fetchProof(entryId) {
    const cached = state.proofCache[entryId];
    if (cached && Date.now() - cached.at < 50 * 60 * 1000) return cached;
    const proof = await rpc('fbt_get_proof', { p_token: state.token, p_entry_id: entryId });
    let items = [];
    const paths = Array.isArray(proof.proof_paths) ? proof.proof_paths : [];
    if (paths.length) {
      const res = await fetch(PROOF_FUNCTION_URL, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'view', token: state.token, entry_id: entryId })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(data.items)) throw new Error(data.error || 'Proof could not be loaded.');
      items = data.items;
    } else if (proof.proof_data_url) {
      items = [{ url: proof.proof_data_url, kind: 'image' }];
    }
    const result = { ...proof, items, at: Date.now() };
    state.proofCache[entryId] = result;
    return result;
  }

  // Quietly preload proofs for recent entries so opening one is instant.
  function scheduleProofPrefetch() {
    if (state.prefetching) return;
    state.prefetching = true;
    setTimeout(async () => {
      try {
        const targets = state.entries
          .filter((e) => e.kind === 'spent' && !e.voided_at && e.has_proof && !state.proofCache[e.id])
          .slice(0, 6);
        for (const e of targets) {
          if (!state.me) break;
          await fetchProof(e.id).catch(() => null);
          await new Promise((r) => setTimeout(r, 250));
        }
      } finally {
        state.prefetching = false;
      }
    }, 900);
  }


  function renderProof(entry, proof) {
    const comments = commentsFor(entry.id);
    const canReview = isMomOrJames();
    const items = Array.isArray(proof.items) ? proof.items : [];
    const proofMedia = items.length
      ? `<div class="proof-wrap"><div class="proof-carousel" id="proofCarousel">${items.map((it) => it.kind === 'video'
        ? `<div class="proof-slide"><video class="proof-video" src="${escapeHtml(it.url)}" controls playsinline preload="metadata"></video></div>`
        : `<div class="proof-slide"><img class="proof-img" alt="Proof uploaded by ${escapeHtml(profileName(entry.actor_id))}" src="${escapeHtml(it.url)}" /></div>`).join('')}</div>${items.length > 1 ? `<div class="proof-count" id="proofCount">1 / ${items.length}</div>` : ''}</div>`
      : '<div class="empty">No proof saved for this entry.</div>';
    $('proofTitle').textContent = `${profileName(entry.actor_id)} · ${fmtPeso(entry.amount_centavos)}`;
    $('proofBody').innerHTML = `
      ${proofMedia}
      <p class="proof-line"><strong>Explanation:</strong> ${escapeHtml(entry.explanation || proof.explanation || '')}</p>
      <div class="detail-grid">
        <div class="detail"><span>Amount</span>${fmtPeso(entry.amount_centavos)}</div>
        <div class="detail"><span>Date</span>${escapeHtml(formatDate(entry.entry_date))}</div>
        <div class="detail"><span>Category</span>${escapeHtml(entry.category || 'Other')}</div>
        <div class="detail"><span>Proof</span>${escapeHtml(entry.proof_type || proof.proof_type || 'Proof')}</div>
      </div>
      <p class="proof-line muted">${entry.reviewed_at ? `Reviewed by ${escapeHtml(actorLabel(entry.reviewed_by))} · ${escapeHtml(formatDateTime(entry.reviewed_at))}` : 'Not reviewed yet'}${entry.review_note ? ` · Note: ${escapeHtml(entry.review_note)}` : ''}</p>
      <div class="replies-head">Replies${comments.length ? ` (${comments.length})` : ''}</div>
      <div class="comments">
        ${comments.length ? comments.map((c) => `<div class="comment"><div class="comment-head"><strong>${escapeHtml(profileName(c.author_id))}</strong><span>${escapeHtml(formatDateTime(c.created_at))}</span></div><div>${escapeHtml(c.body)}</div></div>`).join('') : '<div class="empty compact">No replies yet.</div>'}
      </div>
      ${canReview ? `<div class="chips">${QUICK_REPLIES.map((q) => `<button type="button" class="chip" data-chip="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}</div>` : (entry.actor_id === state.me.id ? `<div class="chips">${SPENDER_QUICK_REPLIES.map((q) => `<button type="button" class="chip" data-chip="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}</div>` : '')}
      <div class="reply-box">
        <textarea id="replyText" rows="1" maxlength="300" placeholder="Write a reply..." aria-label="Reply"></textarea>
        <button type="button" id="sendReplyBtn" class="send-btn">Send</button>
      </div>
    `;
    $('proofBody').querySelectorAll('.proof-img').forEach((img) => {
      img.addEventListener('load', () => img.classList.add('loaded'));
      if (img.complete && img.naturalWidth) img.classList.add('loaded');
      img.addEventListener('click', () => {
        const c = $('proofCarousel');
        const left = c ? c.scrollLeft : 0;
        img.classList.toggle('zoomed');
        if (c) requestAnimationFrame(() => { c.scrollLeft = left; });
      });
    });
    const carousel = $('proofCarousel');
    if (carousel && state.proofIndex > 0) {
      requestAnimationFrame(() => {
        carousel.scrollLeft = state.proofIndex * carousel.clientWidth;
        const count = $('proofCount');
        if (count) count.textContent = `${Math.min(state.proofIndex, items.length - 1) + 1} / ${items.length}`;
      });
    }
    if (carousel) {
      carousel.addEventListener('scroll', () => {
        const count = $('proofCount');
        if (!count) return;
        const idx = Math.min(items.length - 1, Math.max(0, Math.round(carousel.scrollLeft / Math.max(1, carousel.clientWidth))));
        state.proofIndex = idx;
        count.textContent = `${idx + 1} / ${items.length}`;
      }, { passive: true });
    }
    $('proofBody').querySelectorAll('[data-chip]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('replyText').value = chip.dataset.chip;
        submitReply();
      });
    });
    $('sendReplyBtn').addEventListener('click', submitReply);
    $('replyText').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitReply();
      }
    });
    autoMarkReviewed(entry, canReview);
  }

  async function autoMarkReviewed(entry, canReview) {
    if (state.tourProof) return;
    if (!canReview || entry.kind !== 'spent' || entry.reviewed_at) return;
    if (state.autoReviewing === entry.id) return;
    state.autoReviewing = entry.id;
    try {
      await rpc('fbt_mark_reviewed', { p_token: state.token, p_entry_id: entry.id, p_note: '' });
      if (!entry.is_example) {
        sendPush({
          recipients: [entry.actor_id],
          title: 'Spending reviewed',
          body: `${profileName(state.me.id)} reviewed your ${fmtPeso(entry.amount_centavos)} spending.`
        });
      }
      await refreshAndReopen(entry.id);
    } catch (_) {
      // Viewing still works if auto-review fails; entry stays unreviewed.
    } finally {
      state.autoReviewing = null;
    }
  }

  function closeProof() {
    $('proofBody').querySelectorAll('video').forEach((v) => { try { v.pause(); } catch (_) { /* ignore */ } });
    if (!navSyncClosed('overlay', 'proofOverlay')) {
      state.openEntryId = null;
      $('proofOverlay').classList.add('hidden');
    }
  }

  async function refreshAndReopen(entryId) {
    await loadState();
    if (entryId) await openProof(entryId);
  }

  async function submitReply() {
    if (state.sendingReply) return;
    const entryId = state.openEntryId;
    const input = $('replyText');
    const body = input.value.trim();
    if (!body) { showStatus('Write a reply first.', 'err'); return; }
    const sendBtn = $('sendReplyBtn');
    state.sendingReply = true;
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = 'Sending…'; }
    try {
      await rpc('fbt_add_comment', { p_token: state.token, p_entry_id: entryId, p_body: body, p_mark_reviewed: false });
      const entry = state.entries.find((e) => e.id === entryId);
      // Everyone in the conversation gets notified: poster, both parents, James.
      const recipients = [...new Set([entry?.actor_id, 'mom', 'dad', 'james'])];
      sendPush({ recipients, title: `${profileName(state.me.id)} replied`, body: excerpt(body) });
      input.value = '';
      showStatus('Reply sent.');
      await refreshAndReopen(entryId);
    } catch (err) {
      showStatus(`Reply did not go through: ${friendlyError(err)} Your text is still here — tap Send to retry.`, 'err');
      input.focus();
    } finally {
      state.sendingReply = false;
      const btn = $('sendReplyBtn');
      if (btn) { btn.disabled = false; btn.textContent = 'Send'; }
    }
  }

  async function handleAddMoney(e) {
    e.preventDefault();
    $('moneyError').classList.add('hidden');
    if (!parsePesoOrZero($('moneyAmount').value)) {
      const box = $('moneyError');
      box.textContent = 'Enter an amount greater than ₱0.';
      box.classList.remove('hidden');
      return;
    }
    const submitBtn = e.target.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Adding…';
    try {
      const amountCentavos = parsePesoToCentavos($('moneyAmount').value);
      await rpc('fbt_add_money', {
        p_token: state.token,
        p_amount_centavos: amountCentavos,
        p_entry_date: $('moneyDate').value,
        p_note: $('moneyNote').value.trim()
      });
      sendPush({
        recipients: profileIdsExceptMe(),
        title: 'Money added to budget',
        body: `${profileName(state.me.id)} added ${fmtPeso(amountCentavos)} to the budget.`
      });
      $('addMoneyForm').reset();
      $('moneyDate').value = todayISO();
      collapsePanel();
      await loadState();
      showStatus('Money added to the budget.');
    } catch (err) { showStatus(friendlyError(err), 'err'); }
    finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Add money';
    }
  }

  function remainingForEntryDate(dateISO) {
    const end = monthEndISO(monthOf(dateISO || todayISO()));
    let sent = 0, spent = 0;
    for (const e of state.entries) {
      if (e.voided_at || e.entry_date > end) continue;
      if (e.kind === 'sent') sent += e.amount_centavos;
      else if (e.kind === 'spent') spent += e.amount_centavos;
    }
    return sent - spent;
  }

  function updateSpendBalancePreview() {
    const box = $('spendBalancePreview');
    const submitBtn = document.querySelector('#addSpendingForm button[type="submit"]');
    const amt = parsePesoOrZero($('spendAmount').value);
    if (!amt) { box.classList.add('hidden'); if (submitBtn) submitBtn.disabled = false; return; }
    const remaining = remainingForEntryDate($('spendDate').value);
    const after = remaining - amt;
    box.classList.remove('hidden');
    box.classList.toggle('over', after < 0);
    box.textContent = after >= 0
      ? `Budget after posting: ${fmtPeso(after)}`
      : `⚠️ Over budget by ${fmtPeso(-after)}. Remaining budget is ${fmtPeso(remaining)} — reduce the amount to post.`;
    if (submitBtn) submitBtn.disabled = after < 0;
  }

  function renderProofPreview() {
    const box = $('proofPreview');
    const files = Array.from($('proofFile').files || []);
    box.innerHTML = '';
    if (!files.length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    files.slice(0, 6).forEach((f) => {
      if (f.type.startsWith('image/')) {
        const img = document.createElement('img');
        img.className = 'proof-thumb';
        img.alt = f.name;
        img.src = URL.createObjectURL(f);
        box.appendChild(img);
      } else {
        const span = document.createElement('span');
        span.className = 'proof-thumb video';
        span.textContent = '🎬';
        span.title = f.name;
        box.appendChild(span);
      }
    });
    const note = document.createElement('span');
    note.className = 'proof-count';
    note.textContent = `${files.length} file${files.length === 1 ? '' : 's'} selected`;
    box.appendChild(note);
  }

  function setupPullToRefresh() {
    const list = $('entriesList');
    const ind = $('ptrIndicator');
    let startY = null;
    let dy = 0;
    let refreshing = false;
    function overlayOpen() {
      return document.body.classList.contains('tour-lock')
        || Boolean(document.querySelector('.sheet:not(.hidden), .modal-backdrop:not(.hidden), .tour-overlay:not(.hidden)'));
    }
    document.addEventListener('touchstart', (e) => {
      if (refreshing || overlayOpen()) { startY = null; return; }
      if (e.target.closest('input, textarea, select')) { startY = null; return; }
      if (e.target.closest('#entriesList') && list.scrollTop > 0) { startY = null; return; }
      startY = e.touches[0].clientY;
      dy = 0;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (startY === null || refreshing) return;
      dy = e.touches[0].clientY - startY;
      if (dy > 8) {
        e.preventDefault();
        ind.classList.remove('hidden');
        ind.textContent = dy > 70 ? 'Release to refresh' : '↓ Pull to refresh';
      }
    }, { passive: false });
    document.addEventListener('touchend', async () => {
      if (startY === null) return;
      const shouldRefresh = dy > 70 && !refreshing;
      startY = null;
      dy = 0;
      if (!shouldRefresh) { ind.classList.add('hidden'); return; }
      refreshing = true;
      ind.textContent = 'Refreshing…';
      try {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update();
        }
      } catch (_) { /* reload anyway */ }
      window.location.reload();
    });
  }

  function showSpendError(message) {
    const box = $('spendError');
    box.textContent = message;
    box.classList.remove('hidden');
    box.scrollIntoView({ block: 'nearest' });
  }

  async function handleAddSpending(e) {
    e.preventDefault();
    $('spendError').classList.add('hidden');
    const amountCentavosEarly = parsePesoOrZero($('spendAmount').value);
    if (!amountCentavosEarly || amountCentavosEarly <= 0) { showSpendError('Enter an amount greater than ₱0.'); return; }
    const remainingNow = remainingForEntryDate($('spendDate').value);
    if (amountCentavosEarly > remainingNow) { showSpendError(`Not enough budget. Remaining budget is ${fmtPeso(remainingNow)} — this is ${fmtPeso(amountCentavosEarly - remainingNow)} over.`); return; }
    if ($('spendExplanation').value.trim().length < 2) { showSpendError('Please explain what this was for.'); return; }
    const files = Array.from($('proofFile').files || []);
    if (!files.length) { showSpendError('Please attach proof of what you bought or used money for.'); return; }
    const photoCount = files.filter((f) => f.type.startsWith('image/')).length;
    const videoCount = files.filter((f) => f.type.startsWith('video/')).length;
    if (photoCount > 6 || videoCount > 6) { showSpendError('Up to 6 photos and 6 videos only.'); return; }
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (f.type.startsWith('image/') && f.size > 10 * 1024 * 1024) {
        showSpendError(`Photo ${i + 1} is over 10MB. Please pick a smaller photo.`); return;
      }
      if (f.type.startsWith('video/') && f.size > 50 * 1024 * 1024) {
        showSpendError(`Video ${i + 1} is over 50MB. Please pick a shorter video.`); return;
      }
      if (!f.type.startsWith('image/') && !f.type.startsWith('video/')) {
        showSpendError(`File ${i + 1} is not a photo or video.`); return;
      }
    }
    const submitBtn = e.target.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      const paths = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        let uploadFile;
        if (f.type.startsWith('image/')) {
          submitBtn.textContent = `Compressing photo ${i + 1}/${files.length}…`;
          uploadFile = await compressImageToBlob(f);
        } else {
          submitBtn.textContent = `Compressing video ${i + 1}/${files.length}…`;
          uploadFile = await compressVideo(f, (pct) => {
            submitBtn.textContent = `Compressing video ${i + 1}/${files.length}… ${pct}%`;
          });
        }
        submitBtn.textContent = `Uploading ${i + 1}/${files.length}…`;
        paths.push(await uploadProofFile(uploadFile, i));
      }
      submitBtn.textContent = 'Posting…';
      const amountCentavos = parsePesoToCentavos($('spendAmount').value);
      const category = $('spendCategory').value;
      await rpc('fbt_add_spending', {
        p_token: state.token,
        p_amount_centavos: amountCentavos,
        p_entry_date: $('spendDate').value,
        p_category: category,
        p_proof_type: $('proofType').value,
        p_explanation: $('spendExplanation').value.trim(),
        p_proof_data_url: null,
        p_is_example: false,
        p_proof_paths: paths
      });
      sendPush({
        recipients: ['mom', 'dad'],
        title: 'New spending to review',
        body: `${profileName(state.me.id)} posted ${fmtPeso(amountCentavos)} · ${category}`
      });
      $('addSpendingForm').reset();
      $('proofPreview').classList.add('hidden');
      $('proofPreview').innerHTML = '';
      $('spendBalancePreview').classList.add('hidden');
      $('spendDate').value = todayISO();
      $('spendCategory').value = 'Other';
      $('proofType').value = 'Other proof';
      collapsePanel();
      await loadState();
      showStatus('Spending posted. Mom or Dad can review the proof.');
    } catch (err) {
      showSpendError(friendlyError(err));
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Post spending';
    }
  }

  async function uploadProofFile(file, index) {
    const form = new FormData();
    form.append('token', state.token);
    form.append('index', String(index));
    form.append('file', file, file.name || `proof-${index}.jpg`);
    const res = await fetch(PROOF_FUNCTION_URL, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      body: form
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.path) throw new Error(data.error || 'Proof upload failed. Check your connection and try again.');
    return data.path;
  }

  async function decodeImage(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file); } catch (_) { /* fall through to <img> decode */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  async function compressImageToBlob(file) {
    let bitmap;
    try {
      bitmap = await decodeImage(file);
    } catch (_) {
      if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) return file;
      throw new Error('This photo format could not be opened here. Please upload JPG/PNG or a screenshot.');
    }
    const srcW = bitmap.width || bitmap.naturalWidth;
    const srcH = bitmap.height || bitmap.naturalHeight;
    if (!srcW || !srcH) throw new Error('This photo could not be opened. Please upload JPG/PNG or a screenshot.');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const attempts = [[1280, 0.72], [1024, 0.64], [850, 0.56], [700, 0.48]];
    let blob = null;
    for (const [maxDim, q] of attempts) {
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));
      if (blob && blob.size <= 500 * 1024) break;
    }
    if (!blob) throw new Error('Photo compression failed. Please try another photo.');
    return new File([blob], 'proof.jpg', { type: 'image/jpeg' });
  }

  // Re-encode large videos down to 720p / ~1.4Mbps. Small videos pass
  // through untouched. Any failure falls back to the original file.
  async function compressVideo(file, onProgress) {
    if (file.size <= 12 * 1024 * 1024) return file;
    try {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.src = url;
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = resolve;
        video.onerror = () => reject(new Error('video load failed'));
        setTimeout(() => reject(new Error('video load timeout')), 15000);
      });
      const duration = video.duration || 0;
      if (!duration || duration > 300) { URL.revokeObjectURL(url); return file; }
      const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(2, Math.round(video.videoWidth * scale / 2) * 2);
      canvas.height = Math.max(2, Math.round(video.videoHeight * scale / 2) * 2);
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(30);
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          const ac = new AC();
          const srcNode = ac.createMediaElementSource(video);
          const dest = ac.createMediaStreamDestination();
          srcNode.connect(dest);
          dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
        }
      } catch (_) { /* video-only is fine */ }
      const mime = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
        .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
      if (!mime) { URL.revokeObjectURL(url); return file; }
      const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1400000, audioBitsPerSecond: 96000 });
      const chunks = [];
      recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
      const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
      let raf = 0;
      const draw = () => {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (onProgress && duration) onProgress(Math.min(99, Math.round(video.currentTime / duration * 100)));
        if (!video.ended) raf = requestAnimationFrame(draw);
      };
      recorder.start(500);
      await video.play();
      draw();
      await Promise.race([
        new Promise((resolve) => { video.onended = resolve; }),
        new Promise((resolve) => setTimeout(resolve, duration * 1500 + 10000))
      ]);
      cancelAnimationFrame(raf);
      recorder.stop();
      await stopped;
      URL.revokeObjectURL(url);
      const type = mime.split(';')[0];
      const blob = new Blob(chunks, { type });
      if (!blob.size || blob.size >= file.size) return file;
      const ext = type === 'video/mp4' ? 'mp4' : 'webm';
      return new File([blob], `proof.${ext}`, { type });
    } catch (_) {
      return file;
    }
  }

  function makeExampleProof(title, lines, accent = '#1769d6') {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 1000;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 800, 1000);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 10;
    ctx.strokeRect(24, 24, 752, 952);
    ctx.fillStyle = accent;
    ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.fillText('EXAMPLE PROOF', 70, 110);
    ctx.fillStyle = '#17202a';
    ctx.font = 'bold 36px system-ui, sans-serif';
    wrapCanvasText(ctx, title, 70, 185, 660, 44);
    ctx.font = '30px system-ui, sans-serif';
    let y = 310;
    lines.forEach((line) => {
      y = wrapCanvasText(ctx, line, 70, y, 660, 40) + 18;
    });
    ctx.fillStyle = '#687385';
    ctx.font = '24px system-ui, sans-serif';
    ctx.fillText('For testing only — not a real receipt', 70, 920);
    return canvas.toDataURL('image/jpeg', 0.82);
  }

  function wrapCanvasText(ctx, text, x, y, maxWidth, lineHeight) {
    const words = String(text).split(' ');
    let line = '';
    let yy = y;
    words.forEach((word) => {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, yy);
        line = word;
        yy += lineHeight;
      } else {
        line = test;
      }
    });
    if (line) ctx.fillText(line, x, yy);
    return yy;
  }

  function buildExamples() {
    const d0 = recentDate(0);
    const d1 = recentDate(1);
    const d2 = recentDate(2);
    const d3 = recentDate(3);
    const d4 = recentDate(4);
    return [
      {
        actor_id: 'mau', amount_centavos: 45000, entry_date: d1, category: 'Groceries/Food', proof_type: 'Item photo',
        explanation: 'Rice, eggs, and milk for dinner',
        proof_data_url: makeExampleProof('Groceries item photo', ['Rice 5kg', 'Eggs 1 tray', 'Milk', 'Total: ₱450.00', `Date: ${d1}`], '#16834a'),
        comments: []
      },
      {
        actor_id: 'maku', amount_centavos: 12000, entry_date: d0, category: 'Transport', proof_type: 'Ticket/Fare',
        explanation: 'Jeep and tricycle fare to school',
        proof_data_url: makeExampleProof('Fare proof', ['Jeep fare', 'Tricycle fare', 'Total: ₱120.00', `Date: ${d0}`], '#1769d6'),
        comments: []
      },
      {
        actor_id: 'mau', amount_centavos: 6000, entry_date: d0, category: 'Snacks/Drinks', proof_type: 'Item photo',
        explanation: 'Milktea',
        proof_data_url: makeExampleProof('Milktea item photo', ['Milktea', 'Total: ₱60.00', `Date: ${d0}`], '#9a6500'),
        comments: []
      },
      {
        actor_id: 'mau', amount_centavos: 7000, entry_date: d1, category: 'Snacks/Drinks', proof_type: 'Item photo',
        explanation: 'Chips and juice',
        proof_data_url: makeExampleProof('Snacks item photo', ['Chips', 'Juice', 'Total: ₱70.00', `Date: ${d1}`], '#9a6500'),
        comments: []
      },
      {
        actor_id: 'mau', amount_centavos: 8000, entry_date: d2, category: 'Snacks/Drinks', proof_type: 'Receipt',
        explanation: 'Coffee and bread',
        proof_data_url: makeExampleProof('Coffee receipt', ['Coffee', 'Bread', 'TOTAL ₱80.00', `Date: ${d2}`], '#9a6500'),
        comments: []
      },
      {
        actor_id: 'maku', amount_centavos: 10000, entry_date: d2, category: 'Load/Data', proof_type: 'Payment screenshot',
        explanation: 'Load for online class',
        proof_data_url: makeExampleProof('Payment screenshot', ['Load purchase successful', 'Amount: ₱100.00', `Date: ${d2}`], '#3347a8'),
        reviewed_by: 'mom', review_note: 'OK, this is fine',
        comments: [{ author_id: 'mom', body: 'OK, this is fine' }]
      },
      {
        actor_id: 'mau', amount_centavos: 18000, entry_date: d3, category: 'Snacks/Drinks', proof_type: 'Receipt',
        explanation: 'Snacks for merienda',
        proof_data_url: makeExampleProof('Snacks receipt', ['Merienda snacks', 'TOTAL ₱180.00', `Date: ${d3}`], '#9a6500'),
        reviewed_by: 'mom', review_note: 'Please cut spending on this',
        comments: [
          { author_id: 'mom', body: 'Please cut spending on this' },
          { author_id: 'mau', body: "Okay po, I'll lessen snacks" }
        ]
      },
      {
        actor_id: 'maku', amount_centavos: 30000, entry_date: d4, category: 'Household', proof_type: 'Item photo',
        explanation: 'Dish soap and sponge',
        proof_data_url: makeExampleProof('Item photo', ['Dish soap and sponge', 'Amount: ₱300.00', `Date: ${d4}`], '#1769d6'),
        reviewed: true, review_note: 'Okay, reviewed.',
        comments: [{ author_id: 'mom', body: 'Okay, reviewed.' }]
      }
    ];
  }

  async function handleLoadExamples() {
    try {
      const result = await rpc('fbt_load_examples', { p_token: state.token, p_examples: buildExamples() });
      await loadState();
      showStatus(`Loaded ${result.count || 8} example entries. Mom and Dad can practice review and replies.`);
    } catch (err) { showStatus(friendlyError(err), 'err'); }
  }

  function sumBy(entries, keyFn) {
    const out = {};
    entries.forEach((e) => { const k = keyFn(e); out[k] = (out[k] || 0) + e.amount_centavos; });
    return out;
  }
  function round10Pesos(pesos) { return Math.max(10, Math.round(pesos / 10) * 10); }
  function median(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function computeTips(data) {
    const tips = [];
    const isFamilyView = isMomOrJames();
    const month = data.month;
    const dim = daysInMonth(month);
    const now = new Date();
    const isCurrent = month === currentMonth();
    const daysElapsed = isCurrent ? now.getDate() : dim;
    const daysRemainingIncl = isCurrent ? Math.max(1, dim - now.getDate() + 1) : 0;
    const spentEntries = data.spentMonthEntries;
    const spent = data.spentMonth;
    const remaining = data.remaining;
    const avgDaily = daysElapsed > 0 ? spent / daysElapsed : 0;
    const safeDaily = isCurrent ? Math.max(0, remaining / daysRemainingIncl) : 0;
    const daysLasts = avgDaily > 0 ? remaining / avgDaily : Infinity;

    if (!spentEntries.length) {
      return [{ text: 'No spending yet this month. The budget is untouched.', level: 'good', priority: 10 }];
    }

    if (isCurrent && remaining < 0) {
      tips.push({ text: `The budget is over by ${fmtPesoShort(Math.abs(remaining))}. Pause non-essential spending${isFamilyView ? '' : ' and ask Mom or Dad before buying'}.`, level: 'warn', priority: 110 });
    } else if (isCurrent && avgDaily > 0 && daysLasts < daysRemainingIncl) {
      tips.push({ text: `At the current pace, the budget lasts about ${Math.max(0, Math.floor(daysLasts))} days. Safe spend: ${fmtPesoShort(safeDaily)}/day until month-end.`, level: 'warn', priority: 100 });
    } else if (isCurrent && remaining >= 0) {
      tips.push({ text: `Good pace: the budget should last until month-end if daily spend stays under ${fmtPesoShort(safeDaily)}.`, level: 'good', priority: 10 });
    }

    const thresholds = { 'Snacks/Drinks': 10, 'Load/Data': 10, 'Other': 10, 'Transport': 25, 'Household': 20 };
    const weeksElapsed = Math.max(daysElapsed / 7, 1);
    const categoryAdvice = {
      'Snacks/Drinks': 'Small snack buys add up fast.',
      'Load/Data': 'Check promos before buying more load.',
      'Transport': 'Try combining trips when possible.',
      'Household': 'Buy basics in bulk when cheaper.',
      'Other': 'Check if this can wait.'
    };

    const tippedCats = new Set();
    function categoryTips(entries, total, scopeLabel) {
      const byCat = sumBy(entries, (e) => e.category || 'Other');
      Object.entries(byCat).forEach(([cat, amt]) => {
        const limit = thresholds[cat];
        if (!limit || total <= 0) return;
        const pct = Math.round((amt / total) * 100);
        if (pct > limit) {
          const cut = round10Pesos((amt / 100 / weeksElapsed) * 0.2);
          tippedCats.add(cat);
            tips.push({
            text: `${scopeLabel}${cat} is ${pct}% of spending (${fmtPesoShort(amt)}). Cutting about ₱${cut.toLocaleString('en-PH')}/week would help. ${categoryAdvice[cat] || ''}`,
            level: 'warn', priority: 90
          });
        }
      });
    }

    function repeatedTips(entries, scopeLabel) {
      const endDate = isCurrent ? todayISO() : data.end;
      const end = new Date(`${endDate}T00:00:00`);
      const start = new Date(end); start.setDate(start.getDate() - 6);
      const startIso = isoDate(start);
      const groups = {};
      entries.filter((e) => e.amount_centavos <= 10000).forEach((e) => {
        const key = `${e.actor_id}|${e.category || 'Other'}`;
        groups[key] = groups[key] || { actor: e.actor_id, category: e.category || 'Other', week: [], month: [] };
        groups[key].month.push(e);
        if (e.entry_date >= startIso && e.entry_date <= endDate) groups[key].week.push(e);
      });
      Object.values(groups).forEach((g) => {
        const useWeek = g.week.length >= 3;
        const useMonth = g.month.length >= 5;
        if (!useWeek && !useMonth) return;
        const arr = useWeek ? g.week : g.month;
        const total = arr.reduce((s, e) => s + e.amount_centavos, 0);
        const limit = Math.max(100, round10Pesos((total / 100) * 0.5));
        const who = isFamilyView ? `${profileName(g.actor)}: ` : scopeLabel;
        tips.push({
          text: `${who}${arr.length} small ${g.category} purchases ${useWeek ? 'this week' : 'this month'} (${fmtPesoShort(total)} total). Try a ₱${limit.toLocaleString('en-PH')}/week limit.`,
          level: 'warn', priority: 80
        });
      });
    }

    function bigBuyTips(entries, scopeLabel) {
      if (!entries.length) return;
      const med = median(entries.map((e) => e.amount_centavos));
      const biggest = [...entries].sort((a, b) => b.amount_centavos - a.amount_centavos)[0];
      const beforeRemaining = remaining + biggest.amount_centavos;
      const pct = beforeRemaining > 0 ? Math.round((biggest.amount_centavos / beforeRemaining) * 100) : 100;
      if (pct > 25 || (med > 0 && biggest.amount_centavos > med * 3)) {
        tips.push({
          text: `${scopeLabel ? `${scopeLabel}biggest purchase (${fmtPesoShort(biggest.amount_centavos)})` : `One ${fmtPesoShort(biggest.amount_centavos)} purchase`} used about ${pct}% of the remaining budget.${isFamilyView ? ' Check big buys first.' : ' Ask Mom or Dad first for big buys.'}`,
          level: 'warn', priority: 60
        });
      }
    }

    function monthOverMonthTips(entries, scopeLabel) {
      const prevMonth = addMonths(month, -1);
      const prevEntries = state.entries.filter((e) => e.kind === 'spent' && !e.voided_at && monthOf(e.entry_date) === prevMonth && (isFamilyView || e.actor_id === state.me.id));
      const curByCat = sumBy(entries, (e) => e.category || 'Other');
      const prevByCat = sumBy(prevEntries, (e) => e.category || 'Other');
      Object.entries(curByCat).forEach(([cat, amt]) => {
        const prev = prevByCat[cat] || 0;
        if (prev > 0 && amt >= 10000 && amt > prev * 1.3) {
          const pct = Math.round(((amt - prev) / prev) * 100);
          tips.push({ text: `${scopeLabel}${cat} is up ${pct}% vs last month (${fmtPesoShort(prev)} → ${fmtPesoShort(amt)}).`, level: 'warn', priority: 50 });
        }
      });
    }

    if (isFamilyView) {
      categoryTips(spentEntries, spent, '');
      repeatedTips(spentEntries, '');
      const byPerson = sumBy(spentEntries, (e) => e.actor_id);
      Object.entries(byPerson).forEach(([actor, amt]) => {
        const pct = spent > 0 ? Math.round((amt / spent) * 100) : 0;
        if (pct > 55) {
          tips.push({ text: `${profileName(actor)} is ${pct}% of this month's spending (${fmtPesoShort(amt)}). Check if some costs can be reduced or shared.`, level: 'warn', priority: 70 });
        }
      });
      bigBuyTips(spentEntries, '');
      monthOverMonthTips(spentEntries, '');
      if (data.unreviewed >= 3) {
        tips.push({ text: `${data.unreviewed} entries are waiting for your review.`, level: 'warn', priority: 40 });
      }
    } else {
      const own = spentEntries.filter((e) => e.actor_id === state.me.id);
      const ownTotal = own.reduce((s, e) => s + e.amount_centavos, 0);
      if (!own.length) {
        tips.push({ text: 'You have no spending posted this month yet. Add proof when you use the budget.', level: 'good', priority: 20 });
      } else {
        categoryTips(own, ownTotal, 'Your ');
        const byCat = sumBy(own, (e) => e.category || 'Other');
        Object.entries(byCat).forEach(([cat, amt]) => {
          const pct = ownTotal > 0 ? Math.round((amt / ownTotal) * 100) : 0;
          if (pct > 35 && !tippedCats.has(cat) && ['Snacks/Drinks', 'Transport', 'Load/Data', 'Other', 'Household'].includes(cat)) {
            const advice = cat === 'Transport' ? 'Try combining trips.' : cat === 'Snacks/Drinks' ? 'Try a weekly snack limit.' : 'Check if some can be reduced.';
            tips.push({ text: `Your ${cat} is ${pct}% of your spending. ${advice}`, level: 'warn', priority: 70 });
          }
        });
        repeatedTips(own, 'Your ');
        bigBuyTips(own, 'Your ');
        monthOverMonthTips(own, 'Your ');
        const ownUnreviewed = own.filter((e) => !e.reviewed_at).length;
        if (ownUnreviewed >= 2) tips.push({ text: `You have ${ownUnreviewed} entries waiting for Mom or Dad review.`, level: 'warn', priority: 40 });
      }
    }

    return tips.sort((a, b) => b.priority - a.priority);
  }

  function tipIcon(level) {
    return level === 'warn' ? '⚠️' : level === 'good' ? '✅' : '💡';
  }

  function monthSummaryCards(data) {
    const cards = [];
    const spentEntries = data.spentMonthEntries;
    if (!data.sentMonth && !spentEntries.length) {
      return [{ icon: '📊', level: '', text: 'No budget activity this month.' }];
    }
    const pct = data.sentMonth > 0 ? Math.round((data.spentMonth / data.sentMonth) * 100) : null;
    cards.push({
      icon: '💰',
      level: data.spentMonth > data.sentMonth ? 'warn' : 'good',
      text: pct === null
        ? `Spent ${fmtPeso(data.spentMonth)} with no money sent this month.`
        : `Spent ${fmtPeso(data.spentMonth)} of ${fmtPeso(data.sentMonth)} sent (${pct}% used).`
    });
    const byCat = {};
    const byPerson = {};
    let biggest = null;
    for (const e of spentEntries) {
      byCat[e.category] = (byCat[e.category] || 0) + e.amount_centavos;
      byPerson[e.actor_id] = (byPerson[e.actor_id] || 0) + e.amount_centavos;
      if (!biggest || e.amount_centavos > biggest.amount_centavos) biggest = e;
    }
    const topCat = Object.entries(byCat).sort((a, b) => b[1] - a[1])[0];
    if (topCat) cards.push({ icon: '🏆', level: '', text: `Top category: ${topCat[0]} — ${fmtPeso(topCat[1])}.` });
    const people = Object.entries(byPerson).sort((a, b) => b[1] - a[1])
      .map(([id, amt]) => `${state.me && id === state.me.id ? 'You' : profileName(id)} ${fmtPeso(amt)}`);
    if (people.length) cards.push({ icon: '👥', level: '', text: `Who spent: ${people.join(' · ')}.` });
    if (biggest) cards.push({ icon: '🧾', level: '', text: `Biggest buy: ${fmtPeso(biggest.amount_centavos)} · ${biggest.category}${biggest.explanation ? ` — ${biggest.explanation}` : ''}.` });
    const left = data.sentMonth - data.spentMonth;
    cards.push({
      icon: left >= 0 ? '✅' : '⚠️',
      level: left >= 0 ? 'good' : 'warn',
      text: left >= 0 ? `Left over this month: ${fmtPeso(left)}.` : `Over budget this month by ${fmtPeso(-left)}.`
    });
    return cards;
  }

  function renderTips(data) {
    const finished = data.month < todayISO().slice(0, 7);
    state.monthFinished = finished;
    if (finished) {
      const cards = monthSummaryCards(data);
      state.currentTips = cards.map((c) => ({ level: c.level, text: c.text }));
      $('tipsStripTitle').textContent = '📊 Budget Summary';
      $('tipsStrip').innerHTML = cards.map((c) => `<button type="button" class="tip-card ${c.level || ''}"><span class="tip-icon">${c.icon}</span><span class="tip-text">${escapeHtml(c.text)}</span></button>`).join('')
        + `<button type="button" class="tip-card see-all"><span class="tip-icon">📊</span><span class="tip-text">See full summary ›</span></button>`;
      $('tipsFullList').innerHTML = cards.map((c) => `<div class="tip ${c.level || ''}">${c.icon} ${escapeHtml(c.text)}</div>`).join('');
      return;
    }
    $('tipsStripTitle').textContent = '💡 Budget Tips';
    const tips = computeTips(data);
    state.currentTips = tips;
    const strip = tips.slice(0, 3).map((t) => `<button type="button" class="tip-card ${t.level || ''}"><span class="tip-icon">${tipIcon(t.level)}</span><span class="tip-text">${escapeHtml(t.text)}</span></button>`).join('');
    $('tipsStrip').innerHTML = strip + `<button type="button" class="tip-card see-all"><span class="tip-icon">💡</span><span class="tip-text">See all ${tips.length} tip${tips.length === 1 ? '' : 's'} ›</span></button>`;
    $('tipsFullList').innerHTML = tips.map((t) => `<div class="tip ${t.level || ''}">${tipIcon(t.level)} ${escapeHtml(t.text)}</div>`).join('');
  }

  function openTipsOrSummary() {
    if (state.monthFinished) {
      $('summaryModal').classList.remove('hidden');
      navOpen('overlay', 'summaryModal');
      return;
    }
    openTipsSheet();
  }

  function openTipsSheet() {
    $('tipsOverlay').classList.remove('hidden');
    navOpen('overlay', 'tipsOverlay');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
