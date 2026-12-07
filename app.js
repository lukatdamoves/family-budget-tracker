(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const config = window.FBT_CONFIG || {};
  const SUPABASE_URL = String(config.SUPABASE_URL || '').replace(/\/$/, '');
  const SUPABASE_ANON_KEY = String(config.SUPABASE_ANON_KEY || '');
  const TOKEN_KEY = 'fbt_session_token';
  const CATEGORIES = ['Groceries/Food', 'Snacks/Drinks', 'Transport', 'School/Work', 'Load/Data', 'Household', 'Medicine', 'Other'];
  const QUICK_REPLIES = [
    'Please cut spending on this',
    'OK, this is fine',
    'Too expensive, find cheaper next time',
    'Ask me first next time',
    'Wrong proof, please repost'
  ];

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    me: null,
    profiles: [],
    entries: [],
    comments: [],
    reads: [],
    selectedMonth: currentMonth(),
    filter: 'all',
    selectedLoginProfile: 'mom',
    openEntryId: null,
    proofCache: {}
  };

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
    return '₱' + pesos.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtPesoShort(centavos) {
    const pesos = Math.round((Number(centavos) || 0) / 100);
    return '₱' + pesos.toLocaleString('en-PH');
  }

  function parsePesoToCentavos(value) {
    const n = Number(String(value).replace(/,/g, ''));
    if (!Number.isFinite(n) || n <= 0) throw new Error('Enter an amount greater than zero.');
    return Math.round(n * 100);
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
  function isMomOrJames() { return state.me && (state.me.role === 'mom' || state.me.role === 'admin'); }
  function canSpend() { return state.me && ['mau', 'maku', 'james'].includes(state.me.id); }

  function showScreen(name) {
    $('setupScreen').classList.toggle('hidden', name !== 'setup');
    $('loginScreen').classList.toggle('hidden', name !== 'login');
    $('appScreen').classList.toggle('hidden', name !== 'app');
    $('logoutBtn').classList.toggle('hidden', name !== 'app');
  }

  async function init() {
    bindEvents();
    $('moneyDate').value = todayISO();
    $('spendDate').value = todayISO();
    $('monthInput').value = state.selectedMonth;
    renderLoginProfiles();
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
    $('logoutBtn').addEventListener('click', logout);
    $('prevMonthBtn').addEventListener('click', () => setMonth(addMonths(state.selectedMonth, -1)));
    $('nextMonthBtn').addEventListener('click', () => setMonth(addMonths(state.selectedMonth, 1)));
    $('monthInput').addEventListener('change', (e) => setMonth(e.target.value || currentMonth()));
    $('filterTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-filter]');
      if (!btn) return;
      state.filter = btn.dataset.filter;
      document.querySelectorAll('#filterTabs button').forEach((b) => b.classList.toggle('active', b === btn));
      renderEntries(computeMonthData());
    });
    $('refreshBtn').addEventListener('click', async () => {
      try { await loadState(); showStatus('Refreshed.'); } catch (err) { showStatus(friendlyError(err), 'err'); }
    });
    $('addMoneyForm').addEventListener('submit', handleAddMoney);
    $('addSpendingForm').addEventListener('submit', handleAddSpending);
    $('loadExamplesBtn').addEventListener('click', handleLoadExamples);
    $('clearExamplesBtn').addEventListener('click', handleClearExamples);
    $('changePinForm').addEventListener('submit', handleChangePin);
    $('closeProofBtn').addEventListener('click', closeProof);
    $('proofOverlay').addEventListener('click', (e) => { if (e.target === $('proofOverlay')) closeProof(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeProof(); });
  }

  function setMonth(monthStr) {
    state.selectedMonth = monthStr;
    $('monthInput').value = monthStr;
    renderApp();
  }

  function renderLoginProfiles() {
    const wrap = $('loginProfiles');
    const profiles = state.profiles.length ? state.profiles : [
      { id: 'mom', display_name: 'Mom', role: 'mom' },
      { id: 'mau', display_name: 'Mau', role: 'sibling' },
      { id: 'maku', display_name: 'Maku', role: 'sibling' },
      { id: 'james', display_name: 'James', role: 'admin' }
    ];
    wrap.innerHTML = profiles.map((p) => `
      <button type="button" class="profile-btn ${state.selectedLoginProfile === p.id ? 'active' : ''}" data-profile="${escapeHtml(p.id)}" role="radio" aria-checked="${state.selectedLoginProfile === p.id}">
        ${escapeHtml(p.display_name)}<span>${p.role === 'mom' ? 'Adds money, reviews proof' : p.role === 'admin' ? 'Admin' : 'Posts spending + proof'}</span>
      </button>`).join('');
    wrap.querySelectorAll('button[data-profile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedLoginProfile = btn.dataset.profile;
        renderLoginProfiles();
        $('loginPin').focus();
      });
    });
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
    try {
      const result = await rpc('fbt_login', { p_profile_id: state.selectedLoginProfile, p_pin: $('loginPin').value.trim() });
      state.token = result.token;
      localStorage.setItem(TOKEN_KEY, state.token);
      $('loginPin').value = '';
      await loadState();
      showScreen('app');
      showStatus(`Welcome, ${state.me.display_name}.`);
    } catch (err) {
      showStatus(friendlyError(err), 'err');
    }
  }

  function logout() {
    state.token = '';
    state.me = null;
    localStorage.removeItem(TOKEN_KEY);
    closeProof();
    showScreen('login');
  }

  async function loadState() {
    const data = await rpc('fbt_get_state', { p_token: state.token });
    state.me = data.me;
    state.profiles = data.profiles || [];
    state.entries = data.entries || [];
    state.comments = data.comments || [];
    state.reads = data.reads || [];
    state.proofCache = {};
    renderApp();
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

  function renderApp() {
    if (!state.me) return;
    const data = computeMonthData();
    $('meName').textContent = state.me.display_name;
    $('remainingBudget').textContent = fmtPeso(data.remaining);
    $('monthLabel').textContent = monthLabel(data.month);
    $('sentTotal').textContent = '+' + fmtPeso(data.sentCum);
    $('spentTotal').textContent = '-' + fmtPeso(data.spentCum);
    $('unreviewedCount').textContent = String(data.unreviewed);
    $('exampleBanner').classList.toggle('hidden', !data.hasExamples);
    $('monthInput').value = state.selectedMonth;
    $('adminTools').classList.toggle('hidden', !isMomOrJames());
    $('spendingTools').classList.toggle('hidden', !canSpend());
    renderSummaries(data);
    renderTips(data);
    renderEntries(data);
    renderChangePinOptions();
  }

  function renderSummaries(data) {
    const byPerson = {};
    const byCategory = {};
    data.spentMonthEntries.forEach((e) => {
      byPerson[e.actor_id] = (byPerson[e.actor_id] || 0) + e.amount_centavos;
      byCategory[e.category || 'Other'] = (byCategory[e.category || 'Other'] || 0) + e.amount_centavos;
    });
    const personRows = ['mau', 'maku', 'james'].map((id) => `<div class="mini-row"><span>${escapeHtml(profileName(id))}</span><strong>${fmtPeso(byPerson[id] || 0)}</strong></div>`).join('');
    $('personSummary').innerHTML = personRows;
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

  function entryBadges(entry) {
    const badges = [];
    if (entry.is_example) badges.push('<span class="badge example">Example</span>');
    if (entry.kind === 'spent') {
      if (entry.voided_at) badges.push(`<span class="badge voided">Voided by ${escapeHtml(profileName(entry.voided_by))}</span>`);
      else if (entry.reviewed_at) badges.push(`<span class="badge reviewed">Reviewed by ${escapeHtml(profileName(entry.reviewed_by))}</span>`);
      else badges.push('<span class="badge pending">Not reviewed yet</span>');
      const count = commentsFor(entry.id).length;
      if (count) badges.push(`<span class="badge">${count} repl${count === 1 ? 'y' : 'ies'}</span>`);
      if (hasNewReply(entry)) badges.push('<span class="badge new">New reply</span>');
    }
    return badges.join('');
  }

  function renderEntries(data) {
    const list = $('entriesList');
    let rows = data.monthEntries;
    if (state.filter === 'not_reviewed') rows = rows.filter((e) => e.kind === 'spent' && !e.voided_at && !e.reviewed_at);
    if (state.filter === 'reviewed') rows = rows.filter((e) => e.kind === 'spent' && !e.voided_at && e.reviewed_at);
    if (state.filter === 'voided') rows = rows.filter((e) => e.kind === 'spent' && e.voided_at);
    if (!rows.length) {
      list.innerHTML = '<div class="empty">No entries for this view yet.</div>';
      return;
    }
    list.innerHTML = rows.map((e) => {
      if (e.kind === 'sent') {
        return `<article class="entry sent">
          <div class="entry-main"><div><div class="entry-title">Money sent by ${escapeHtml(profileName(e.actor_id))}</div>
          <div class="entry-meta">${escapeHtml(formatDate(e.entry_date))}${e.explanation ? ' · ' + escapeHtml(e.explanation) : ''}</div></div>
          <div class="entry-amount sent">+${fmtPeso(e.amount_centavos)}</div></div>
          <div class="badges">${entryBadges(e)}</div></article>`;
      }
      return `<button type="button" class="entry ${e.voided_at ? 'voided' : ''}" data-entry="${e.id}">
        <div class="entry-main"><div><div class="entry-title">${escapeHtml(profileName(e.actor_id))} · ${escapeHtml(e.category || 'Other')}</div>
        <div class="entry-meta">${escapeHtml(formatDate(e.entry_date))} · ${escapeHtml(e.proof_type || 'Proof')}<br>${escapeHtml(e.explanation || '')}</div></div>
        <div class="entry-amount spent">-${fmtPeso(e.amount_centavos)}</div></div>
        <div class="badges">${entryBadges(e)}</div></button>`;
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
    $('proofBody').innerHTML = '<div class="empty">Loading proof…</div>';
    try {
      if (!state.proofCache[entryId]) {
        state.proofCache[entryId] = await rpc('fbt_get_proof', { p_token: state.token, p_entry_id: entryId });
      }
      await rpc('fbt_mark_read', { p_token: state.token, p_entry_id: entryId }).catch(() => null);
      const nowIso = new Date().toISOString();
      const existing = state.reads.find((r) => r.entry_id === entryId);
      if (existing) existing.last_read_at = nowIso;
      else state.reads.push({ entry_id: entryId, profile_id: state.me.id, last_read_at: nowIso });
      renderProof(entry, state.proofCache[entryId]);
      renderEntries(computeMonthData());
    } catch (err) {
      $('proofBody').innerHTML = `<div class="empty">${escapeHtml(friendlyError(err))}</div>`;
    }
  }

  function renderProof(entry, proof) {
    const comments = commentsFor(entry.id);
    const canReview = isMomOrJames();
    const proofImg = proof.proof_data_url
      ? `<img class="proof-img" alt="Proof uploaded by ${escapeHtml(profileName(entry.actor_id))}" src="${proof.proof_data_url}" />`
      : '<div class="empty">No proof image saved for this entry.</div>';
    $('proofTitle').textContent = `${profileName(entry.actor_id)} · ${fmtPeso(entry.amount_centavos)}`;
    $('proofBody').innerHTML = `
      ${proofImg}
      <div class="badges">${entryBadges(entry)}</div>
      <div class="detail-grid">
        <div class="detail"><span>Amount</span>${fmtPeso(entry.amount_centavos)}</div>
        <div class="detail"><span>Date</span>${escapeHtml(formatDate(entry.entry_date))}</div>
        <div class="detail"><span>Category</span>${escapeHtml(entry.category || 'Other')}</div>
        <div class="detail"><span>Proof type</span>${escapeHtml(entry.proof_type || proof.proof_type || 'Proof')}</div>
        <div class="detail"><span>Explanation</span>${escapeHtml(entry.explanation || proof.explanation || '')}</div>
        <div class="detail"><span>Review</span>${entry.voided_at ? `Voided by ${escapeHtml(profileName(entry.voided_by))} · ${escapeHtml(formatDateTime(entry.voided_at))}` : entry.reviewed_at ? `Reviewed by ${escapeHtml(profileName(entry.reviewed_by))} · ${escapeHtml(formatDateTime(entry.reviewed_at))}` : 'Not reviewed yet'}</div>
      </div>
      ${entry.review_note ? `<p><strong>Review note:</strong> ${escapeHtml(entry.review_note)}</p>` : ''}
      ${entry.void_note ? `<p><strong>Void note:</strong> ${escapeHtml(entry.void_note)}</p>` : ''}
      <h3>Replies</h3>
      <div class="comments">
        ${comments.length ? comments.map((c) => `<div class="comment"><div class="comment-head"><strong>${escapeHtml(profileName(c.author_id))}</strong><span>${escapeHtml(formatDateTime(c.created_at))}</span></div><div>${escapeHtml(c.body)}</div></div>`).join('') : '<div class="empty">No replies yet.</div>'}
      </div>
      ${canReview ? `<div class="chips">${QUICK_REPLIES.map((q) => `<button type="button" class="chip" data-chip="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}</div>` : ''}
      <label>Reply
        <textarea id="replyText" rows="2" maxlength="300" placeholder="Write a reply..."></textarea>
      </label>
      <div class="review-actions">
        <button type="button" id="sendReplyBtn" class="primary">Reply</button>
        ${canReview ? '<button type="button" id="replyReviewBtn">Reply + mark reviewed</button><button type="button" id="markReviewedBtn">Mark reviewed</button>' : ''}
      </div>
      ${canReview ? `<label style="margin-top:12px">Void note
        <input id="voidNote" type="text" maxlength="160" placeholder="Reason if voiding" />
      </label>
      <div class="review-actions">
        ${entry.voided_at ? '<button type="button" id="unvoidBtn">Unvoid entry</button>' : '<button type="button" id="voidBtn" class="danger-outline">Void entry</button>'}
      </div>` : ''}
    `;
    $('proofBody').querySelectorAll('[data-chip]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('replyText').value = chip.dataset.chip;
        $('replyText').focus();
      });
    });
    $('sendReplyBtn').addEventListener('click', () => submitReply(false));
    if (canReview) {
      $('replyReviewBtn').addEventListener('click', () => submitReply(true));
      $('markReviewedBtn').addEventListener('click', markReviewed);
      const voidBtn = $('voidBtn');
      const unvoidBtn = $('unvoidBtn');
      if (voidBtn) voidBtn.addEventListener('click', () => voidEntry(true));
      if (unvoidBtn) unvoidBtn.addEventListener('click', () => voidEntry(false));
    }
  }

  function closeProof() {
    state.openEntryId = null;
    $('proofOverlay').classList.add('hidden');
  }

  async function refreshAndReopen(entryId) {
    await loadState();
    if (entryId) await openProof(entryId);
  }

  async function submitReply(markReviewed) {
    const entryId = state.openEntryId;
    const body = $('replyText').value.trim();
    if (!body) { showStatus('Write a reply first.', 'err'); return; }
    try {
      await rpc('fbt_add_comment', { p_token: state.token, p_entry_id: entryId, p_body: body, p_mark_reviewed: Boolean(markReviewed) });
      showStatus(markReviewed ? 'Reply sent and marked reviewed.' : 'Reply sent.');
      await refreshAndReopen(entryId);
    } catch (err) { showStatus(friendlyError(err), 'err'); }
  }

  async function markReviewed() {
    const entryId = state.openEntryId;
    const note = $('replyText').value.trim();
    try {
      await rpc('fbt_mark_reviewed', { p_token: state.token, p_entry_id: entryId, p_note: note });
      showStatus('Marked reviewed.');
      await refreshAndReopen(entryId);
    } catch (err) { showStatus(friendlyError(err), 'err'); }
  }

  async function voidEntry(voidIt) {
    const entryId = state.openEntryId;
    const note = ($('voidNote')?.value || $('replyText')?.value || '').trim();
    try {
      await rpc('fbt_void_entry', { p_token: state.token, p_entry_id: entryId, p_note: note, p_void: Boolean(voidIt) });
      showStatus(voidIt ? 'Entry voided. Amount restored.' : 'Entry unvoided.');
      await refreshAndReopen(entryId);
    } catch (err) { showStatus(friendlyError(err), 'err'); }
  }

  async function handleAddMoney(e) {
    e.preventDefault();
    try {
      await rpc('fbt_add_money', {
        p_token: state.token,
        p_amount_centavos: parsePesoToCentavos($('moneyAmount').value),
        p_entry_date: $('moneyDate').value,
        p_note: $('moneyNote').value.trim()
      });
      $('addMoneyForm').reset();
      $('moneyDate').value = todayISO();
      await loadState();
      showStatus('Money added to the budget.');
    } catch (err) { showStatus(friendlyError(err), 'err'); }
  }

  async function handleAddSpending(e) {
    e.preventDefault();
    const file = $('proofFile').files?.[0];
    if (!file) { showStatus('Please attach proof of what you bought or used money for.', 'err'); return; }
    const submitBtn = e.target.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Compressing proof…';
    try {
      const proofDataUrl = await compressProofFile(file);
      await rpc('fbt_add_spending', {
        p_token: state.token,
        p_amount_centavos: parsePesoToCentavos($('spendAmount').value),
        p_entry_date: $('spendDate').value,
        p_category: $('spendCategory').value,
        p_proof_type: $('proofType').value,
        p_explanation: $('spendExplanation').value.trim(),
        p_proof_data_url: proofDataUrl,
        p_is_example: false
      });
      $('addSpendingForm').reset();
      $('spendDate').value = todayISO();
      $('spendCategory').value = 'Other';
      $('proofType').value = 'Other proof';
      await loadState();
      showStatus('Spending posted. Mom can review the proof.');
    } catch (err) {
      showStatus(friendlyError(err), 'err');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Post spending';
    }
  }

  async function decodeImage(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file); } catch (_) { /* fall through */ }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }

  async function compressProofFile(file) {
    let bitmap;
    try {
      bitmap = await decodeImage(file);
    } catch (_) {
      throw new Error('This photo format could not be opened here. Please upload JPG/PNG or a screenshot.');
    }
    const srcW = bitmap.width || bitmap.naturalWidth;
    const srcH = bitmap.height || bitmap.naturalHeight;
    if (!srcW || !srcH) throw new Error('This photo could not be opened. Please upload JPG/PNG or a screenshot.');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const maxDims = [1200, 1000, 850, 700, 550];
    const qualities = [0.72, 0.64, 0.56, 0.48, 0.4];
    let best = '';
    for (const maxDim of maxDims) {
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const q of qualities) {
        const dataUrl = canvas.toDataURL('image/jpeg', q);
        best = dataUrl;
        if (dataUrl.length <= 480000) return dataUrl;
      }
    }
    if (best && best.length <= 600000) return best;
    throw new Error('Proof photo is still too large after compression. Please retake it closer or upload a screenshot.');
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
        actor_id: 'maku', amount_centavos: 30000, entry_date: d4, category: 'Other', proof_type: 'Other proof',
        explanation: 'Wrong entry example',
        proof_data_url: makeExampleProof('Other proof', ['Wrong entry example', 'Amount: ₱300.00', `Date: ${d4}`], '#b3261e'),
        voided: true, void_note: 'Voided example — wrong amount',
        comments: [{ author_id: 'mom', body: 'Voided example — wrong amount' }]
      }
    ];
  }

  async function handleLoadExamples() {
    try {
      const result = await rpc('fbt_load_examples', { p_token: state.token, p_examples: buildExamples() });
      await loadState();
      showStatus(`Loaded ${result.count || 8} example entries. Mom can practice review, replies, and void.`);
    } catch (err) { showStatus(friendlyError(err), 'err'); }
  }

  async function handleClearExamples() {
    try {
      const result = await rpc('fbt_clear_examples', { p_token: state.token });
      closeProof();
      await loadState();
      showStatus(`Cleared ${result.count || 0} example entries.`);
    } catch (err) { showStatus(friendlyError(err), 'err'); }
  }

  function renderChangePinOptions() {
    const select = $('changePinProfile');
    select.innerHTML = state.profiles.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.display_name)}</option>`).join('');
    if (state.me?.id === 'james') {
      $('changePinProfileWrap').classList.remove('hidden');
      $('currentPinWrap').classList.add('hidden');
      select.value = 'mom';
    } else {
      $('changePinProfileWrap').classList.add('hidden');
      $('currentPinWrap').classList.remove('hidden');
      select.value = state.me?.id || 'mau';
    }
  }

  async function handleChangePin(e) {
    e.preventDefault();
    const profileId = state.me?.id === 'james' ? $('changePinProfile').value : state.me.id;
    const newPin = $('newPin').value.trim();
    const currentPin = $('currentPin').value.trim();
    if (!/^[0-9]{4,8}$/.test(newPin)) { showStatus('New PIN must be 4–8 digits.', 'err'); return; }
    try {
      await rpc('fbt_change_pin', { p_token: state.token, p_profile_id: profileId, p_current_pin: currentPin, p_new_pin: newPin });
      $('changePinForm').reset();
      renderChangePinOptions();
      showStatus(`PIN changed for ${profileName(profileId)}.`);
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
      tips.push({ text: `The budget is over by ${fmtPesoShort(Math.abs(remaining))}. Pause non-essential spending and ask Mom before buying.`, level: 'warn', priority: 110 });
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

    function categoryTips(entries, total, scopeLabel) {
      const byCat = sumBy(entries, (e) => e.category || 'Other');
      Object.entries(byCat).forEach(([cat, amt]) => {
        const limit = thresholds[cat];
        if (!limit || total <= 0) return;
        const pct = Math.round((amt / total) * 100);
        if (pct > limit) {
          const cut = round10Pesos((amt / 100 / weeksElapsed) * 0.2);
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
          text: `${scopeLabel}One ${fmtPesoShort(biggest.amount_centavos)} purchase used about ${pct}% of the remaining budget. Ask Mom first for big buys.`,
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
        tips.push({ text: `${data.unreviewed} entries are waiting for Mom review.`, level: 'warn', priority: 40 });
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
          if (pct > 35 && ['Snacks/Drinks', 'Transport', 'Load/Data', 'Other', 'Household'].includes(cat)) {
            const advice = cat === 'Transport' ? 'Try combining trips.' : cat === 'Snacks/Drinks' ? 'Try a weekly snack limit.' : 'Check if some can be reduced.';
            tips.push({ text: `Your ${cat} is ${pct}% of your spending. ${advice}`, level: 'warn', priority: 70 });
          }
        });
        repeatedTips(own, 'Your ');
        bigBuyTips(own, 'Your ');
        monthOverMonthTips(own, 'Your ');
        const ownUnreviewed = own.filter((e) => !e.reviewed_at).length;
        if (ownUnreviewed >= 2) tips.push({ text: `You have ${ownUnreviewed} entries waiting for Mom review.`, level: 'warn', priority: 40 });
      }
    }

    return tips.sort((a, b) => b.priority - a.priority).slice(0, 3);
  }

  function renderTips(data) {
    const tips = computeTips(data);
    $('tipsList').innerHTML = tips.map((t) => `<div class="tip ${t.level || ''}">${escapeHtml(t.text)}</div>`).join('');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
