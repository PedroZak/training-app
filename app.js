'use strict';

let state; // atalho para Store.data
const WEEKDAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const WEEKDAY_SHORT = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];

let editorWorkoutId = null; // qual treino está aberto no editor (Treinos tab)
let workoutsSub = 'lib'; // sub-aba de Treinos: 'lib' (Biblioteca) | 'build' (Montar treino)
let editTagId = null; // tag que está sendo montada
let libOpenTag; // tag aberta na Biblioteca (undefined = a atual)
let libOpenWorkout = null; // treino aberto para visualização
const expandedLib = new Set(); // fotos abertas na visualização da Biblioteca
let calCursor = new Date(); // mês visível no calendário
let calSelectedDate = null;

// Treinos são dinâmicos: a ordem fica em state.workoutOrder; arquivados somem das abas mas mantêm o histórico.
// Cada treino pertence a uma tag; a tag atual (state.activeTagId) é a que a tela Hoje mostra.
function allWorkoutIds() { return state.workoutOrder.filter((id) => state.workouts[id]); }
function getTag(id) { return state.tags.find((t) => t.id === id) || null; }
function activeTag() { return getTag(state.activeTagId); }
function tagWorkoutIds(tagId) { return allWorkoutIds().filter((id) => state.workouts[id].tagId === tagId); }
function tagActiveWorkoutIds(tagId) { return tagWorkoutIds(tagId).filter((id) => !state.workouts[id].archived); }
function activeWorkoutIds() { return tagActiveWorkoutIds(state.activeTagId); }
function wkLabel(w) { return w.label || w.id; }
function nextLabel(tagId) {
  const used = new Set(tagWorkoutIds(tagId).map((id) => wkLabel(state.workouts[id])));
  const letter = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((l) => !used.has(l));
  if (letter) return letter;
  let n = 1;
  while (used.has('T' + n)) n++;
  return 'T' + n;
}

// Tela atual sobrevive ao "puxar para atualizar" (recarrega a página): guardada só na sessão.
const UI_KEY = 'training-app:ui';
function readUI() { try { return JSON.parse(sessionStorage.getItem(UI_KEY) || '{}'); } catch (e) { return {}; } }
function saveUI(patch) { try { sessionStorage.setItem(UI_KEY, JSON.stringify({ ...readUI(), ...patch })); } catch (e) { /* sem sessionStorage */ } }

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function boot() {
  Store.load();
  state = Store.data;
  Catalog.setCustom(state.customExercises);

  // vira o dia: reseta o checklist. Sem agenda fixa, nenhum treino vem pré-selecionado.
  if (state.today.date !== todayISO()) {
    state.today = { date: todayISO(), workoutId: null, checked: [] };
    Store.save();
  }
  const sel = state.workouts[state.today.workoutId];
  const foraDoAtual = sel && (sel.archived || sel.tagId !== state.activeTagId);
  if (state.today.workoutId && (!sel || (foraDoAtual && !state.today.fromLibrary))) {
    state.today.workoutId = null;
    state.today.checked = [];
    Store.save();
  }

  // restaura a tela em que o usuário estava (puxar para atualizar não pode voltar para a Home)
  const ui = readUI();
  if (ui.editorWorkoutId) editorWorkoutId = ui.editorWorkoutId;
  if (ui.workoutsSub === 'build') workoutsSub = 'build';
  if (ui.editTagId) editTagId = ui.editTagId;
  if (ui.libOpenTag !== undefined) libOpenTag = ui.libOpenTag;
  if (ui.libOpenWorkout) libOpenWorkout = ui.libOpenWorkout;
  if (/^\d{4}-\d{2}$/.test(ui.cal || '')) calCursor = new Date(Number(ui.cal.slice(0, 4)), Number(ui.cal.slice(5)) - 1, 1);
  if (ui.calSelectedDate) calSelectedDate = ui.calSelectedDate;

  wireNav();
  wireSettingsView();
  wireExportView();
  wireMigration();
  wireMediaFallback();
  wirePicker();
  wireImport();
  unifySharedLoads();
  renderAll();
  if (['workouts', 'calendar', 'evolution', 'settings'].includes(ui.view)) switchView(ui.view);
  setInterval(tickTimerDisplay, 1000);
  initCatalog();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

function renderAll() {
  renderHome();
  renderWorkoutsTab();
  renderCalendar();
  renderEvolution();
  renderSettings();
}

// ---------------------------------------------------------------------------
// Navegação (bottom nav + views)
// ---------------------------------------------------------------------------
function wireNav() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
}

function switchView(name) {
  document.querySelectorAll('.view').forEach((v) => (v.hidden = v.dataset.view !== name));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  saveUI({ view: name });
  if (name === 'home') renderHome();
  else if (name === 'workouts') renderWorkoutsTab();
  else if (name === 'calendar') renderCalendar();
  else if (name === 'evolution') renderEvolution();
  window.scrollTo({ top: 0 });
}

// ---------------------------------------------------------------------------
// Utils
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatDatePt(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function daysAgoLabel(iso) {
  if (!iso) return 'nunca feito';
  const diff = Math.round((new Date(todayISO() + 'T00:00:00') - new Date(iso + 'T00:00:00')) / 86400000);
  if (diff === 0) return 'hoje';
  if (diff === 1) return 'ontem';
  if (diff > 1) return `há ${diff} dias`;
  return formatDatePt(iso);
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2200);
}

// ---------------------------------------------------------------------------
// HOME ("Hoje")
// ---------------------------------------------------------------------------
function renderHome() {
  const wrap = document.getElementById('home-view');
  const info = currentWeekInfo(state.settings);
  const dow = new Date().getDay();

  const wkButtons = activeWorkoutIds().map((id) => {
    const w = state.workouts[id];
    const active = state.today.workoutId === id;
    return `<button class="wk-btn ${active ? 'active' : ''}" style="--wk-color:${w.color}" data-pick="${id}">
      ${escapeHtml(wkLabel(w))}<span class="wk-last">${daysAgoLabel(w.lastPerformedAt)}</span>
    </button>`;
  }).join('');

  const mesoColor = info.isDeload ? DELOAD_COLOR : MESO_COLORS[info.mesoKey];

  // cardio disponível todos os dias: marca como feito quando quiser (um registro por dia)
  const cardioDone = isCardioDoneToday();
  const cardioNote = `
      <div class="card cardio-card">
        <div><b>🏃 Cardio</b><div class="ex-meta" style="margin-top:2px">${escapeHtml(CARDIO_INFO[info.mesoKey])}</div></div>
        <button type="button" class="${cardioDone ? 'btn-secondary cardio-done' : 'btn-primary cardio-btn'}" id="cardio-toggle-btn">${cardioDone ? '✓ Feito hoje' : 'Marcar como feito'}</button>
      </div>`;

  // treino escolhido na Biblioteca (de outra tag ou arquivado): aviso e volta ao atual
  const chosen = state.workouts[state.today.workoutId];
  const outside = chosen && !activeWorkoutIds().includes(chosen.id);
  const outsideBanner = outside ? `
    <div class="card lib-banner" style="--wk-color:${chosen.color}">
      <div><b>Treino da Biblioteca</b><div class="ex-meta">${escapeHtml(getTag(chosen.tagId)?.name || '')} · ${escapeHtml(chosen.name)}. Amanhã a tela volta ao seu treino atual.</div></div>
      <button type="button" class="btn-secondary" id="back-current-btn">Voltar ao meu treino</button>
    </div>` : '';

  const header = `
    <div class="card meso-banner" style="--meso-color:${mesoColor}">
      <div>
        <div class="meso-title">${escapeHtml(info.meso.label)}</div>
        <div class="meso-detail">Semana ${info.weekNum}/12 · ${info.meso.series} · ${info.meso.pct}</div>
      </div>
      <span class="pill" style="background:${mesoColor}29;color:${mesoColor}">${info.isDeload ? 'Deload · -40%' : info.mesoKey}</span>
    </div>
    <div class="card">
      <div class="ex-meta">${WEEKDAY_NAMES[dow]}, ${formatDatePt(state.today.date).slice(0, 5)} · ${escapeHtml(activeTag().name)} · escolha o treino de hoje</div>
      <div class="today-pick">${wkButtons}</div>
    </div>
    ${outsideBanner}
    ${cardioNote}
  `;

  const wid = state.today.workoutId;
  let body = '';
  if (wid && state.workouts[wid]) {
    body = renderWorkoutCard(state.workouts[wid], info.mesoKey, true);
  } else {
    body = '<div class="card empty-state">Escolha um treino acima para começar.</div>';
  }

  wrap.innerHTML = header + body;
  wireWorkoutCardEvents(wrap, true);

  const backBtn = wrap.querySelector('#back-current-btn');
  if (backBtn) backBtn.addEventListener('click', () => {
    if (state.today.checked.length && !confirm('Há exercícios marcados neste treino. Voltar vai desmarcá-los. Continuar?')) return;
    state.today.workoutId = null;
    state.today.checked = [];
    state.today.fromLibrary = false;
    Store.save();
    renderHome();
  });

  const cardioBtn = wrap.querySelector('#cardio-toggle-btn');
  if (cardioBtn) cardioBtn.addEventListener('click', toggleCardioDone);

  wrap.querySelectorAll('[data-pick]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = b.dataset.pick;
      if (state.today.workoutId !== id) {
        state.today.workoutId = id;
        state.today.checked = [];
      }
      state.today.fromLibrary = false;
      Store.save();
      renderHome();
    });
  });
}

function renderWorkoutCard(workout, mesoKey, interactive) {
  const total = workout.exercises.length;
  const doneCount = interactive ? workout.exercises.filter((e) => state.today.checked.includes(e.id)).length : 0;

  const rows = workout.exercises.length
    ? workout.exercises.map((e) => renderExerciseRow(e, mesoKey, interactive)).join('')
    : '<div class="empty-state">Este treino ainda não tem exercícios. Adicione na aba Treinos.</div>';

  const finishBtn = interactive
    ? `<div class="finish-bar"><button class="btn-primary" id="finish-btn" ${doneCount === 0 ? 'disabled' : ''}>Concluir treino (${doneCount}/${total})</button></div>`
    : '';

  let seriesRing = '';
  if (interactive) {
    const seriesDone = workout.exercises.filter((e) => state.today.checked.includes(e.id)).reduce((sum, e) => sum + (Number(e.sets) || 0), 0);
    const { seriesMin, seriesMax } = MESO_INFO[mesoKey];
    const pct = Math.max(0, Math.min(1, seriesDone / seriesMax));
    const circumference = 138.2;
    const offset = circumference * (1 - pct);
    const ringColor = seriesDone >= seriesMin ? 'var(--success)' : 'var(--wk-color)';
    seriesRing = `
      <div class="series-ring-row">
        <svg class="series-ring" viewBox="0 0 56 56">
          <circle class="series-ring-track" cx="28" cy="28" r="22"></circle>
          <circle class="series-ring-fill" cx="28" cy="28" r="22" style="stroke:${ringColor};stroke-dashoffset:${offset}"></circle>
        </svg>
        <div class="series-ring-info">
          <div class="value tnum">${seriesDone} séries</div>
          <div class="target">meta do ${mesoKey}: ${seriesMin}-${seriesMax}/grupo</div>
        </div>
      </div>`;
  }

  return `
    <div class="card" style="--wk-color:${workout.color}">
      <div class="workout-title-row">
        <span class="workout-dot" style="background:${workout.color}"></span>
        <div><h2>${escapeHtml(workout.name)}</h2><div class="sub">${escapeHtml(workout.subtitle)}</div></div>
      </div>
      <div class="workout-last">Último: ${daysAgoLabel(workout.lastPerformedAt)}${workout.lastPerformedAt ? ' · ' + formatDatePt(workout.lastPerformedAt) : ''}</div>
      ${seriesRing}
      ${workout.warmup ? `<div class="warmup-note">Aquecimento: ${escapeHtml(workout.warmup)}</div>` : ''}
      <div class="exercise-list" data-workout="${workout.id}">${rows}</div>
    </div>
    ${finishBtn}
  `;
}

function renderExerciseRow(e, mesoKey, interactive) {
  const done = interactive && state.today.checked.includes(e.id);
  const target = e.reps[mesoKey];
  const numericWeight = parseFloat(String(e.weight).replace(',', '.'));
  const isPR = interactive && e.bestWeight != null && Number.isFinite(numericWeight) && numericWeight === e.bestWeight && e.bestWeight > 0;
  const cat = interactive && e.exerciseId ? Catalog.get(e.exerciseId) : null;
  const mediaOpen = !!cat && expandedMedia.has(e.id);
  return `
    <div class="exercise-row ${done ? 'done' : ''}" data-ex="${e.id}">
      ${interactive ? `<button class="ex-check" data-check="${e.id}">${done ? '✓' : ''}</button>` : '<span style="width:28px"></span>'}
      <div class="ex-body">
        <div class="ex-head">
          <div class="ex-name">${escapeHtml(Catalog.name(e))}${e.isNew ? '<span class="ex-new-badge">NOVO</span>' : ''}${isPR ? '<span class="pr-badge">🏆 PR</span>' : ''}</div>
          ${cat ? `<button type="button" class="ex-chevron" data-media-toggle="${e.id}" aria-expanded="${mediaOpen}" aria-controls="media-${e.id}" aria-label="Ver execução de ${escapeHtml(cat.name_pt)}"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M5 7.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : ''}
        </div>
        ${mediaOpen ? mediaPanelHTML(e.id, cat) : ''}
        <div class="ex-meta">${escapeHtml(e.grip)} · ${e.sets}x</div>
        <div class="ex-target tnum">${escapeHtml(target)} reps <span class="rest-tag">· descanso ${escapeHtml(e.rest)}</span></div>
        ${e.notes ? `<div class="ex-notes">${escapeHtml(e.notes)}</div>` : ''}
        ${interactive ? `
        <div class="ex-controls">
          <div class="weight-field">
            <button type="button" data-weight-step="-2.5" data-weight="${e.id}">−</button>
            <input type="number" inputmode="decimal" step="0.5" placeholder="0" value="${e.weight || ''}" class="tnum" data-weight-input="${e.id}">
            <span>kg</span>
            <button type="button" data-weight-step="2.5" data-weight="${e.id}">+</button>
          </div>
          ${e.weightUpdatedAt ? `<span class="weight-updated">atualizado ${daysAgoLabel(e.weightUpdatedAt)}</span>` : ''}
          <button class="rest-btn" data-rest="${e.id}">⏱ ${e.restSec}s</button>
        </div>` : ''}
      </div>
    </div>
  `;
}

function wireWorkoutCardEvents(root, interactive) {
  if (!interactive) return;
  root.querySelectorAll('[data-check]').forEach((btn) => {
    btn.addEventListener('click', () => toggleCheck(btn.dataset.check));
  });
  root.querySelectorAll('[data-media-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => toggleMedia(btn));
  });
  root.querySelectorAll('[data-weight-input]').forEach((inp) => {
    inp.addEventListener('change', () => saveWeight(inp.dataset.weightInput, inp.value));
  });
  root.querySelectorAll('[data-weight-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = findExerciseById(btn.dataset.weight);
      const current = parseFloat(String(ex.weight).replace(',', '.')) || 0;
      const next = Math.max(0, current + parseFloat(btn.dataset.weightStep));
      saveWeight(ex.id, String(next));
    });
  });
  root.querySelectorAll('[data-rest]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const exId = btn.dataset.rest;
      const ex = findExerciseById(exId);
      startTimer(ex.restSec, Catalog.name(ex));
    });
  });
  const finishBtn = root.querySelector('#finish-btn');
  if (finishBtn) finishBtn.addEventListener('click', finishWorkout);
}

// Todas as células conhecidas: as dos treinos + as trocadas/removidas (para o calendário resolver nomes antigos).
function allCells() { return [...Object.values(state.workouts).flatMap((w) => w.exercises), ...state.retiredExercises]; }
function findExerciseById(exId) { return allCells().find((e) => e.id === exId) || null; }

function hasWeight(ex) { return String(ex.weight ?? '').trim() !== ''; }

// Guarda a última carga/recorde por exercício do catálogo: quando ele voltar a um treino, a carga volta junto.
function rememberWeight(ex) {
  if (!ex || !ex.exerciseId) return;
  if (!hasWeight(ex) && ex.bestWeight == null) return;
  const prev = state.weightMemory[ex.exerciseId];
  const bests = [ex.bestWeight, prev && prev.bestWeight].filter((n) => Number.isFinite(n));
  state.weightMemory[ex.exerciseId] = {
    weight: hasWeight(ex) ? ex.weight : (prev ? prev.weight : ''),
    bestWeight: bests.length ? Math.max(...bests) : null,
    weightUpdatedAt: ex.weightUpdatedAt || (prev && prev.weightUpdatedAt) || null,
  };
}

// Preenche a memória com as cargas que já existem nas células vinculadas (sem sobrescrever entradas existentes).
function seedWeightMemory() {
  let n = 0;
  for (const e of allCells()) {
    if (!e.exerciseId || state.weightMemory[e.exerciseId]) continue;
    if (!hasWeight(e) && e.bestWeight == null) continue;
    rememberWeight(e);
    n++;
  }
  if (n) Store.save();
}

// Mesmo exercício = mesma carga e recorde em qualquer treino/tag.
function syncLoads(src) {
  if (!src.exerciseId) return;
  for (const w of Object.values(state.workouts)) {
    for (const c of w.exercises) {
      if (c === src || c.exerciseId !== src.exerciseId) continue;
      c.weight = src.weight;
      c.bestWeight = src.bestWeight;
      c.weightUpdatedAt = src.weightUpdatedAt;
    }
  }
}

// Alinha cargas já divergentes (mesmo exercício em 2 treinos): vale a atualização mais recente.
function unifySharedLoads() {
  const groups = new Map();
  for (const w of Object.values(state.workouts)) {
    for (const c of w.exercises) {
      if (!c.exerciseId) continue;
      if (!groups.has(c.exerciseId)) groups.set(c.exerciseId, []);
      groups.get(c.exerciseId).push(c);
    }
  }
  let changed = 0;
  for (const cells of groups.values()) {
    if (cells.length < 2) continue;
    const src = cells.filter(hasWeight).sort((x, y) => String(y.weightUpdatedAt || '').localeCompare(String(x.weightUpdatedAt || '')))[0];
    if (!src) continue;
    const bests = cells.map((c) => c.bestWeight).filter((n) => Number.isFinite(n));
    const best = bests.length ? Math.max(...bests) : null;
    for (const c of cells) {
      if (c.weight === src.weight && c.bestWeight === best && c.weightUpdatedAt === src.weightUpdatedAt) continue;
      c.weight = src.weight;
      c.bestWeight = best;
      c.weightUpdatedAt = src.weightUpdatedAt;
      changed++;
    }
  }
  if (changed) Store.save();
  return changed;
}

function applyMemory(cell, mem) {
  cell.weight = mem.weight ?? '';
  cell.bestWeight = mem.bestWeight ?? null;
  cell.weightUpdatedAt = mem.weightUpdatedAt ?? null;
}

// Nova célula de treino para um exercício do catálogo; `from` (opcional) herda séries/reps/descanso/notas da célula trocada.
function newCell(cat, from) {
  return {
    id: uid('ex'), exerciseId: cat.id, name: cat.name_pt,
    grip: from ? from.grip : '—', sets: from ? from.sets : 3,
    reps: from ? { ...from.reps } : { M1: '10-12', M2: '8-10', M3: '6-8' },
    rest: from ? from.rest : '60-90s', restSec: from ? from.restSec : 75,
    notes: from ? from.notes : '', isNew: from ? from.isNew : true,
    weight: '', weightUpdatedAt: null, bestWeight: null,
  };
}

// Tira a célula do treino sem perder nada: a carga vai para a memória e a célula fica em retiredExercises (histórico).
function retireCell(w, cell, reason, replacedBy) {
  rememberWeight(cell);
  w.exercises = w.exercises.filter((x) => x.id !== cell.id);
  state.retiredExercises.push({ ...cell, retiredAt: todayISO(), retiredFrom: w.id, retiredReason: reason, replacedBy: replacedBy || null });
}

function toggleCheck(exId) {
  const idx = state.today.checked.indexOf(exId);
  const willCheck = idx === -1;
  if (willCheck) state.today.checked.push(exId);
  else state.today.checked.splice(idx, 1);
  Store.save();
  renderHome();
  if (willCheck) {
    const ex = findExerciseById(exId);
    if (ex && ex.restSec) startTimer(ex.restSec, Catalog.name(ex));
  }
}

function saveWeight(exId, value) {
  const ex = findExerciseById(exId);
  if (!ex) return;
  ex.weight = value;
  ex.weightUpdatedAt = todayISO();
  const numeric = parseFloat(String(value).replace(',', '.'));
  if (Number.isFinite(numeric) && numeric > 0) {
    if (ex.bestWeight == null) {
      ex.bestWeight = numeric;
    } else if (numeric > ex.bestWeight) {
      ex.bestWeight = numeric;
      showToast(`🏆 Novo recorde em ${Catalog.name(ex)}: ${numeric}kg!`);
    }
  }
  syncLoads(ex);
  rememberWeight(ex);
  logWeightHistory(ex);
  Store.save();
  renderHome();
}

// Guarda 1 ponto por exercício por dia (edições no mesmo dia atualizam o ponto, não duplicam).
// Fica preso ao exerciseId (não ao id da célula), então sobrevive a trocas de exercício.
function logWeightHistory(ex) {
  if (!ex.exerciseId) return;
  const numeric = parseFloat(String(ex.weight).replace(',', '.'));
  if (!Number.isFinite(numeric) || numeric <= 0) return;
  const dateISO = todayISO();
  const existing = state.weightLog.find((h) => h.exerciseId === ex.exerciseId && h.dateISO === dateISO);
  if (existing) existing.weight = numeric;
  else state.weightLog.push({ exerciseId: ex.exerciseId, weight: numeric, dateISO });
}

// Cria um ponto inicial por exercício com peso conhecido (weightMemory) mas ainda sem nenhum
// ponto no histórico. Idempotente (por exerciseId+data), então é seguro chamar sempre — inclusive
// antes de vincular ao catálogo (quando weightMemory ainda está vazia) e de novo depois.
// Não reconstrói o passado — é só o ponto de partida do gráfico.
function seedWeightHistory() {
  let n = 0;
  for (const [exerciseId, mem] of Object.entries(state.weightMemory)) {
    if (state.weightLog.some((h) => h.exerciseId === exerciseId)) continue;
    const numeric = parseFloat(String(mem.weight).replace(',', '.'));
    if (!Number.isFinite(numeric) || numeric <= 0) continue;
    state.weightLog.push({ exerciseId, weight: numeric, dateISO: mem.weightUpdatedAt || todayISO() });
    n++;
  }
  if (n) Store.save();
}

function finishWorkout() {
  const wid = state.today.workoutId;
  if (!wid || state.today.checked.length === 0) return;
  const log = {
    id: uid('log'),
    workoutId: wid,
    dateISO: state.today.date,
    completedAt: new Date().toISOString(),
    exerciseIds: [...state.today.checked],
  };
  state.logs.push(log);
  state.workouts[wid].lastPerformedAt = state.today.date;
  state.today.checked = [];
  Store.save();
  showToast(`${state.workouts[wid].name} registrado! 💪`);
  renderAll();
}

function isCardioDoneToday() {
  return state.logs.some((l) => l.workoutId === 'CARDIO' && l.dateISO === state.today.date);
}

function toggleCardioDone() {
  const existing = state.logs.find((l) => l.workoutId === 'CARDIO' && l.dateISO === state.today.date);
  if (existing) {
    state.logs = state.logs.filter((l) => l.id !== existing.id);
    showToast('Cardio desmarcado.');
  } else {
    state.logs.push({
      id: uid('log'),
      workoutId: 'CARDIO',
      dateISO: state.today.date,
      completedAt: new Date().toISOString(),
      exerciseIds: [],
    });
    showToast('Cardio registrado! 🏃');
  }
  Store.save();
  renderAll();
}

// ---------------------------------------------------------------------------
// Cronômetro de descanso
// ---------------------------------------------------------------------------
const Timer = { remaining: 0, total: 0, label: '', running: false, tickHandle: null };

function startTimer(seconds, label) {
  Timer.remaining = seconds;
  Timer.total = seconds;
  Timer.label = label;
  Timer.running = true;
  document.getElementById('timer-overlay').hidden = false;
  renderTimer();
}

function tickTimerDisplay() {
  if (!Timer.running) return;
  Timer.remaining -= 1;
  if (Timer.remaining <= 0) {
    Timer.remaining = 0;
    Timer.running = false;
    beep();
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  }
  renderTimer();
}

const TIMER_RING_CIRCUMFERENCE = 175.93;

function renderTimer() {
  const overlay = document.getElementById('timer-overlay');
  if (overlay.hidden) return;
  const m = Math.floor(Timer.remaining / 60);
  const s = Timer.remaining % 60;
  overlay.querySelector('.timer-time').textContent = `${m}:${String(s).padStart(2, '0')}`;
  overlay.querySelector('.timer-label').textContent = 'Descanso · ' + Timer.label;
  const pct = Timer.total > 0 ? Timer.remaining / Timer.total : 0;
  document.getElementById('timer-ring-fill').style.strokeDashoffset = TIMER_RING_CIRCUMFERENCE * (1 - pct);
}

function wireTimerControls() {
  document.getElementById('timer-minus').addEventListener('click', () => { Timer.remaining = Math.max(0, Timer.remaining - 15); renderTimer(); });
  document.getElementById('timer-plus').addEventListener('click', () => { Timer.remaining += 15; renderTimer(); });
  document.getElementById('timer-pause').addEventListener('click', (e) => {
    Timer.running = !Timer.running;
    e.target.textContent = Timer.running ? 'Pausar' : 'Retomar';
  });
  document.getElementById('timer-close').addEventListener('click', () => {
    Timer.running = false;
    document.getElementById('timer-overlay').hidden = true;
  });
}

// Fim do descanso: volume 0.5 (era 0.2, ~8 dB mais alto), mantido por 0,25s antes de decair para
// ser percebido melhor. O contexto é fechado ao terminar: sem isso, vários descansos num treino
// acumulam contextos abertos e o navegador pode parar de tocar o som.
const BEEP_VOLUME = 0.5;
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.frequency.value = 880;
    const t = ctx.currentTime;
    g.gain.setValueAtTime(BEEP_VOLUME, t);
    g.gain.setValueAtTime(BEEP_VOLUME, t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    o.onended = () => ctx.close();
    o.start(t);
    o.stop(t + 0.7);
  } catch (e) { /* sem áudio disponível */ }
}

// ---------------------------------------------------------------------------
// TREINOS (visualizar/editar estrutura)
// ---------------------------------------------------------------------------
function renderWorkoutsTab() {
  const wrap = document.getElementById('workouts-view');
  const sub = (key, label) => `<button type="button" class="seg-btn ${workoutsSub === key ? 'active' : ''}" data-sub="${key}">${label}</button>`;
  wrap.innerHTML = `<div class="seg">${sub('lib', 'Biblioteca')}${sub('build', 'Montar treino')}</div><div id="wk-sub"></div>`;
  wrap.querySelectorAll('[data-sub]').forEach((b) => b.addEventListener('click', () => setWorkoutsSub(b.dataset.sub)));
  const box = wrap.querySelector('#wk-sub');
  if (workoutsSub === 'lib') renderLibrary(box); else renderBuilder(box);
}

function setWorkoutsSub(key) {
  workoutsSub = key;
  saveUI({ workoutsSub });
  renderWorkoutsTab();
}

// ---------------------------------------------------------------------------
// BIBLIOTECA (tags com treinos; somente leitura + "Fazer hoje")
// ---------------------------------------------------------------------------
function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

function renderLibrary(box) {
  const openTag = libOpenTag === undefined ? state.activeTagId : libOpenTag;
  const tags = state.tags.filter((t) => !t.archived)
    .sort((x, y) => (y.id === state.activeTagId) - (x.id === state.activeTagId));
  const archived = state.tags.filter((t) => t.archived);
  const mesoKey = currentWeekInfo(state.settings).mesoKey;

  const cards = tags.map((t) => {
    const ids = tagWorkoutIds(t.id);
    const open = openTag === t.id;
    const current = t.id === state.activeTagId;
    let body = '';
    if (open) {
      const chips = ids.map((id) => {
        const w = state.workouts[id];
        return `<button type="button" class="tab-btn ${libOpenWorkout === id ? 'active' : ''}" style="--tab-color:${w.color}" data-lib-workout="${id}">${escapeHtml(wkLabel(w))}${w.archived ? ' <small>arq.</small>' : ''}</button>`;
      }).join('');
      const view = ids.includes(libOpenWorkout) ? renderLibraryWorkout(state.workouts[libOpenWorkout], mesoKey)
        : (ids.length ? '<p class="ex-meta">Toque em um treino para ver os exercícios.</p>' : '<p class="ex-meta">Esta tag ainda não tem treinos.</p>');
      body = `<div class="lib-actions">${current ? '' : `<button type="button" class="btn-primary lib-current" data-set-current="${t.id}">Tornar atual</button>`}<button type="button" class="btn-secondary" data-tag-menu="${t.id}">⋯ Opções</button></div>
        <div class="tabs lib-chips">${chips}</div>${view}`;
    }
    return `<div class="card lib-tag">
      <button type="button" class="lib-head" data-lib-tag="${t.id}" aria-expanded="${open}">
        <span><b>${escapeHtml(t.name)}</b>${current ? '<span class="lib-badge">Treino Atual</span>' : ''}<span class="ex-meta">${plural(ids.length, 'treino')}</span></span>
        <span class="lib-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>
      </button>${body}
    </div>`;
  }).join('');

  const archivedCard = archived.length ? `<div class="card"><h2 style="font-size:16px;margin-bottom:6px">Tags arquivadas</h2>${archived.map((t) => `<div class="archive-row"><div><div class="archive-name">${escapeHtml(t.name)}</div><div class="ex-meta">${plural(tagWorkoutIds(t.id).length, 'treino')}</div></div><button type="button" class="btn-secondary" data-unarchive-tag="${t.id}">Reativar</button></div>`).join('')}</div>` : '';

  box.innerHTML = `${cards}<button type="button" class="add-ex-btn" id="new-tag-btn">＋ Nova tag</button><button type="button" class="add-ex-btn" id="import-tag-btn">⬆ Importar treino (JSON)</button>${archivedCard}`;
  wireLibrary(box);
}

// Visualização parecida com a tela Hoje, sem marcar, editar peso nem cronômetro.
function renderLibraryWorkout(w, mesoKey) {
  const rows = w.exercises.length
    ? w.exercises.map((e) => renderReadonlyRow(e, mesoKey)).join('')
    : '<div class="empty-state">Este treino ainda não tem exercícios.</div>';
  return `<div class="lib-view" style="--wk-color:${w.color}">
    <div class="workout-title-row"><span class="workout-dot" style="background:${w.color}"></span><div><h2>${escapeHtml(w.name)}</h2><div class="sub">${escapeHtml(w.subtitle)}</div></div></div>
    <div class="workout-last">Último: ${daysAgoLabel(w.lastPerformedAt)}${w.archived ? ' · arquivado' : ''} · reps do ${mesoKey}</div>
    ${w.warmup ? `<div class="warmup-note">Aquecimento: ${escapeHtml(w.warmup)}</div>` : ''}
    <div class="exercise-list">${rows}</div>
    <button type="button" class="btn-primary" data-do-today="${w.id}" style="margin-top:10px" ${w.exercises.length ? '' : 'disabled'}>Fazer hoje</button>
  </div>`;
}

function renderReadonlyRow(e, mesoKey) {
  const cat = e.exerciseId ? Catalog.get(e.exerciseId) : null;
  const open = !!cat && expandedLib.has(e.id);
  return `<div class="exercise-row lib-row" data-ex="${e.id}">
    <div class="ex-body">
      <div class="ex-head">
        <div class="ex-name">${escapeHtml(Catalog.name(e))}</div>
        ${cat ? `<button type="button" class="ex-chevron" data-media-toggle="${e.id}" aria-expanded="${open}" aria-controls="media-lib-${e.id}" aria-label="Ver execução de ${escapeHtml(cat.name_pt)}"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M5 7.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : ''}
      </div>
      ${open ? mediaPanelHTML('lib-' + e.id, cat) : ''}
      <div class="ex-meta">${escapeHtml(e.grip)} · ${e.sets}x</div>
      <div class="ex-target tnum">${escapeHtml(e.reps[mesoKey])} reps <span class="rest-tag">· descanso ${escapeHtml(e.rest)}</span></div>
      ${e.notes ? `<div class="ex-notes">${escapeHtml(e.notes)}</div>` : ''}
      <div class="lib-load tnum">${hasWeight(e) ? 'Carga: ' + escapeHtml(String(e.weight).replace('.', ',')) + ' kg' : 'Sem carga registrada'}</div>
    </div>
  </div>`;
}

function wireLibrary(box) {
  box.querySelectorAll('[data-lib-tag]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.libTag;
    const openNow = libOpenTag === undefined ? state.activeTagId : libOpenTag;
    libOpenTag = openNow === id ? null : id;
    libOpenWorkout = null;
    saveUI({ libOpenTag, libOpenWorkout });
    renderWorkoutsTab();
  }));
  box.querySelectorAll('[data-lib-workout]').forEach((b) => b.addEventListener('click', () => {
    libOpenWorkout = libOpenWorkout === b.dataset.libWorkout ? null : b.dataset.libWorkout;
    saveUI({ libOpenWorkout });
    renderWorkoutsTab();
  }));
  box.querySelectorAll('[data-media-toggle]').forEach((b) => b.addEventListener('click', () => toggleMedia(b, expandedLib, 'lib-')));
  box.querySelectorAll('[data-do-today]').forEach((b) => b.addEventListener('click', () => doToday(b.dataset.doToday)));
  box.querySelectorAll('[data-set-current]').forEach((b) => b.addEventListener('click', () => setCurrentTag(b.dataset.setCurrent)));
  box.querySelectorAll('[data-tag-menu]').forEach((b) => b.addEventListener('click', () => tagMenu(b.dataset.tagMenu)));
  box.querySelectorAll('[data-unarchive-tag]').forEach((b) => b.addEventListener('click', () => {
    const t = getTag(b.dataset.unarchiveTag);
    t.archived = false;
    Store.save();
    renderAll();
    showToast(`“${t.name}” reativada.`);
  }));
  const add = box.querySelector('#new-tag-btn');
  if (add) add.addEventListener('click', createTag);
  box.querySelector('#import-tag-btn').addEventListener('click', openImport);
}

// Só hoje: abre o treino na tela Hoje sem mudar o treino atual.
function doToday(wid) {
  const w = state.workouts[wid];
  if (!w) return;
  if (state.today.workoutId !== wid) {
    if (state.today.checked.length && !confirm('Há exercícios marcados no treino de hoje. Trocar de treino vai desmarcá-los. Continuar?')) return;
    state.today.checked = [];
  }
  state.today.workoutId = wid;
  state.today.fromLibrary = !activeWorkoutIds().includes(wid);
  Store.save();
  switchView('home');
}

// Passa a ser o treino de todos os dias (a tag anterior continua na Biblioteca).
function setCurrentTag(tagId) {
  const t = getTag(tagId);
  if (!t || t.archived || tagId === state.activeTagId) return;
  if (!tagActiveWorkoutIds(tagId).length) { alert('Essa tag ainda não tem treinos ativos. Monte ao menos um antes.'); return; }
  const aviso = state.today.checked.length ? ' Os exercícios marcados hoje serão desmarcados.' : '';
  if (!confirm(`Usar “${t.name}” como treino atual? “${activeTag().name}” continua salvo na Biblioteca.${aviso}`)) return;
  state.activeTagId = tagId;
  state.today.workoutId = null;
  state.today.checked = [];
  state.today.fromLibrary = false;
  editTagId = tagId;
  libOpenTag = tagId;
  libOpenWorkout = null;
  saveUI({ editTagId, libOpenTag, libOpenWorkout });
  Store.save();
  renderAll();
  showToast(`“${t.name}” é o treino atual.`);
}

// ---------------------------------------------------------------------------
// Tags: criar, renomear, duplicar, copiar treino, arquivar
// ---------------------------------------------------------------------------
function askName(msg, current) {
  const v = prompt(msg, current || '');
  return v === null ? null : v.trim().slice(0, 40);
}

function newTag(name) {
  const t = { id: uid('tag'), name, archived: false };
  state.tags.push(t);
  return t;
}

function editTag(tagId) {
  editTagId = tagId;
  editorWorkoutId = null;
  saveUI({ editTagId });
  setWorkoutsSub('build');
}

function createTag() {
  const name = askName('Nome da nova tag (ex.: Full Body):');
  if (!name) return;
  const t = newTag(name);
  Store.save();
  editTag(t.id);
  showToast(`Tag “${name}” criada. Crie os treinos dela com ＋ Novo.`);
}

// Cópia independente (exercícios, séries e reps); a carga segue compartilhada pelo exercício.
function copyWorkout(w, tagId) {
  const taken = new Set(tagWorkoutIds(tagId).map((id) => wkLabel(state.workouts[id])));
  const id = uid('wk');
  const copy = JSON.parse(JSON.stringify(w));
  state.workouts[id] = {
    ...copy, id, tagId,
    label: taken.has(wkLabel(w)) ? nextLabel(tagId) : wkLabel(w),
    lastPerformedAt: null,
    exercises: copy.exercises.map((e) => ({ ...e, id: uid('ex') })),
  };
  state.workoutOrder.push(id);
  return id;
}

async function tagMenu(tagId) {
  const t = getTag(tagId);
  if (!t) return;
  const current = tagId === state.activeTagId;
  const options = [
    { label: 'Renomear', value: 'rename' },
    { label: 'Duplicar tag', value: 'dup' },
    { label: 'Copiar um treino para outra tag', value: 'copy' },
    { label: 'Editar em Montar treino', value: 'edit' },
  ];
  if (!current) options.push({ label: 'Arquivar tag', value: 'archive' });
  const choice = await askChoice({ title: t.name, text: current ? 'Este é o treino atual.' : '', options });
  if (choice === 'rename') {
    const name = askName('Novo nome da tag:', t.name);
    if (!name) return;
    t.name = name;
    Store.save();
    renderAll();
  } else if (choice === 'dup') {
    const name = askName('Nome da cópia:', `${t.name} (cópia)`.slice(0, 40));
    if (!name) return;
    const ids = tagWorkoutIds(tagId);
    const nt = newTag(name);
    ids.forEach((id) => copyWorkout(state.workouts[id], nt.id));
    libOpenTag = nt.id;
    libOpenWorkout = null;
    saveUI({ libOpenTag, libOpenWorkout });
    Store.save();
    renderAll();
    showToast(`Tag “${name}” criada com ${plural(ids.length, 'treino')}.`);
  } else if (choice === 'copy') {
    await copyWorkoutFlow(tagId);
  } else if (choice === 'edit') {
    editTag(tagId);
  } else if (choice === 'archive') {
    if (!confirm(`Arquivar “${t.name}”? Ela sai da lista; o histórico e as cargas continuam guardados.`)) return;
    t.archived = true;
    const sel = state.workouts[state.today.workoutId];
    if (sel && sel.tagId === tagId) { state.today.workoutId = null; state.today.checked = []; state.today.fromLibrary = false; }
    if (editTagId === tagId) editTagId = null;
    Store.save();
    renderAll();
    showToast(`“${t.name}” arquivada.`);
  }
}

async function copyWorkoutFlow(tagId) {
  const ids = tagWorkoutIds(tagId);
  if (!ids.length) { alert('Essa tag não tem treinos para copiar.'); return; }
  const wid = await askChoice({
    title: 'Qual treino copiar?', text: '',
    options: ids.map((id) => ({ label: `${wkLabel(state.workouts[id])} · ${state.workouts[id].subtitle || state.workouts[id].name}`, value: id })),
  });
  if (!wid) return;
  const dest = await askChoice({
    title: 'Copiar para qual tag?', text: '',
    options: [...state.tags.filter((t) => t.id !== tagId && !t.archived).map((t) => ({ label: t.name, value: t.id })), { label: '＋ Nova tag…', value: 'new' }],
  });
  if (!dest) return;
  let target = getTag(dest);
  if (dest === 'new') {
    const name = askName('Nome da nova tag:');
    if (!name) return;
    target = newTag(name);
  }
  copyWorkout(state.workouts[wid], target.id);
  libOpenTag = target.id;
  libOpenWorkout = null;
  saveUI({ libOpenTag, libOpenWorkout });
  Store.save();
  renderAll();
  showToast(`Treino copiado para “${target.name}”.`);
}

// ---------------------------------------------------------------------------
// MONTAR TREINO (editor de uma tag)
// ---------------------------------------------------------------------------
function renderBuilder(wrap) {
  if (!editTagId || !getTag(editTagId) || getTag(editTagId).archived) editTagId = state.activeTagId;
  const current = editTagId === state.activeTagId;
  const active = tagActiveWorkoutIds(editTagId);
  if (!editorWorkoutId || !active.includes(editorWorkoutId)) editorWorkoutId = active[0] || null;
  const archived = tagWorkoutIds(editTagId).filter((id) => state.workouts[id].archived);
  const tagSelect = `<div class="field-row"><label for="edit-tag">Tag que você está montando</label><select id="edit-tag">${state.tags.filter((t) => !t.archived).map((t) => `<option value="${t.id}" ${t.id === editTagId ? 'selected' : ''}>${escapeHtml(t.name)}${t.id === state.activeTagId ? ' — Treino Atual' : ''}</option>`).join('')}</select></div>`;
  const tabs = active.map((id) => `<button class="tab-btn ${editorWorkoutId === id ? 'active' : ''}" style="--tab-color:${state.workouts[id].color}" data-tab="${id}">${escapeHtml(wkLabel(state.workouts[id]))}</button>`).join('')
    + '<button type="button" class="tab-btn tab-add" id="add-workout-btn" aria-label="Criar novo treino">＋ Novo</button>';
  const archivedCard = archived.length ? `
    <div class="card" style="margin-top:16px">
      <h2 style="font-size:16px;margin-bottom:4px">Treinos arquivados</h2>
      <p class="ex-meta" style="margin-bottom:6px">Ficam fora das abas e da tela Hoje; dá para fazê-los pela Biblioteca. Histórico e cargas continuam guardados.</p>
      ${archived.map((id) => {
        const a = state.workouts[id];
        return `<div class="archive-row"><div><div class="archive-name">${escapeHtml(a.name)} <span class="ex-meta">(${escapeHtml(wkLabel(a))})</span></div><div class="ex-meta">${escapeHtml(a.subtitle || 'sem subtítulo')} · ${plural(a.exercises.length, 'exercício')} · último: ${daysAgoLabel(a.lastPerformedAt)}</div></div><button type="button" class="btn-secondary" data-reactivate="${id}">Reativar</button></div>`;
      }).join('')}
    </div>` : '';

  if (!editorWorkoutId) {
    wrap.innerHTML = `${tagSelect}<div class="tabs">${tabs}</div><div class="card empty-state">Nenhum treino ativo nesta tag. Toque em ＋ Novo.</div>${archivedCard}`;
    wireWorkoutsTop(wrap);
    return;
  }

  const w = state.workouts[editorWorkoutId];
  const info = currentWeekInfo(state.settings);
  const exCards = w.exercises.map((e, i) => renderEditorExercise(e, i, w.exercises.length)).join('');
  const lastActive = current && active.length <= 1;

  wrap.innerHTML = `
    ${tagSelect}
    <div class="tabs">${tabs}</div>
    <div class="card">
      <div class="field-row">
        <label>Nome do treino</label>
        <input type="text" id="w-name" value="${escapeHtml(w.name)}">
      </div>
      <div class="field-row">
        <label>Subtítulo (grupos musculares)</label>
        <input type="text" id="w-subtitle" value="${escapeHtml(w.subtitle)}">
      </div>
      <div class="field-row">
        <label>Aquecimento (opcional)</label>
        <input type="text" id="w-warmup" value="${escapeHtml(w.warmup || '')}">
      </div>
    </div>
    <div id="editor-exercises">${exCards}</div>
    <button class="add-ex-btn" id="add-ex-btn">+ adicionar exercício</button>
    <button type="button" class="btn-secondary" id="archive-workout-btn" style="width:100%;margin-top:14px" ${lastActive ? 'disabled' : ''}>Arquivar este treino</button>
    ${lastActive ? '<p class="ex-meta" style="text-align:center;margin-top:6px">O treino atual precisa de ao menos um treino ativo.</p>' : ''}
    ${archivedCard}
    <div style="height:16px"></div>
    <div class="ex-meta" style="text-align:center">Mesociclo atual em destaque: ${info.mesoKey}</div>
  `;

  wireWorkoutsTop(wrap);
  document.getElementById('w-name').addEventListener('change', (e) => { w.name = e.target.value; Store.save(); renderAll(); });
  document.getElementById('w-subtitle').addEventListener('change', (e) => { w.subtitle = e.target.value; Store.save(); renderAll(); });
  document.getElementById('w-warmup').addEventListener('change', (e) => { w.warmup = e.target.value; Store.save(); renderAll(); });
  document.getElementById('archive-workout-btn').addEventListener('click', () => archiveWorkout(w.id));
  wireEditorEvents(w);
}

function wireWorkoutsTop(wrap) {
  const sel = wrap.querySelector('#edit-tag');
  if (sel) sel.addEventListener('change', () => {
    editTagId = sel.value;
    editorWorkoutId = null;
    saveUI({ editTagId });
    renderWorkoutsTab();
  });
  wrap.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    editorWorkoutId = b.dataset.tab;
    saveUI({ editorWorkoutId });
    renderWorkoutsTab();
  }));
  const add = wrap.querySelector('#add-workout-btn');
  if (add) add.addEventListener('click', addWorkout);
  wrap.querySelectorAll('[data-reactivate]').forEach((b) => b.addEventListener('click', () => reactivateWorkout(b.dataset.reactivate)));
}

const WORKOUT_COLORS = ['#3b82f6', '#ef4444', '#f97316', '#eab308', '#8b5cf6', '#14b8a6', '#ec4899', '#84cc16', '#06b6d4', '#f43f5e'];

function addWorkout() {
  const tagId = editTagId || state.activeTagId;
  const id = uid('wk');
  const label = nextLabel(tagId);
  const inUse = new Set(tagWorkoutIds(tagId).map((x) => state.workouts[x].color)); // evita repetir cor dentro da tag
  const color = WORKOUT_COLORS.find((c) => !inUse.has(c)) || WORKOUT_COLORS[tagWorkoutIds(tagId).length % WORKOUT_COLORS.length];
  state.workouts[id] = { id, tagId, label, name: `Treino ${label}`, subtitle: '', color, warmup: '', lastPerformedAt: null, archived: false, exercises: [] };
  state.workoutOrder.push(id);
  editorWorkoutId = id;
  saveUI({ editorWorkoutId });
  Store.save();
  renderAll();
  showToast(`Treino ${label} criado. Adicione os exercícios abaixo.`);
}

function archiveWorkout(id) {
  const w = state.workouts[id];
  if (!w || (w.tagId === state.activeTagId && activeWorkoutIds().length <= 1)) return;
  if (!confirm(`Arquivar “${w.name}”? Ele some das abas e da tela Hoje, mas o histórico e as cargas ficam guardados. Você pode reativar em “Treinos arquivados”.`)) return;
  w.archived = true;
  if (state.today.workoutId === id) { state.today.workoutId = null; state.today.checked = []; }
  editorWorkoutId = tagActiveWorkoutIds(w.tagId)[0] || null;
  saveUI({ editorWorkoutId });
  Store.save();
  renderAll();
  showToast(`“${w.name}” arquivado.`);
}

function reactivateWorkout(id) {
  const w = state.workouts[id];
  if (!w) return;
  w.archived = false;
  editorWorkoutId = id;
  saveUI({ editorWorkoutId });
  Store.save();
  renderAll();
  showToast(`“${w.name}” reativado.`);
}

function renderEditorExercise(e, index, total) {
  const cat = e.exerciseId ? Catalog.get(e.exerciseId) : null;
  const tag = cat ? (cat.custom ? ' (personalizado)' : ' (do catálogo)') : ' (sem vínculo)';
  return `
    <div class="editor-ex-card" data-ex-edit="${e.id}">
      <div class="editor-ex-head">
        <b>#${index + 1}</b>
        <div style="display:flex;gap:6px">
          <button class="icon-btn" data-move="up" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn" data-move="down" ${index === total - 1 ? 'disabled' : ''}>↓</button>
          <button class="icon-btn btn-danger" data-del>✕</button>
        </div>
      </div>
      <div class="field-row"><label>Exercício${tag}</label>
        <div class="name-row">
          <button type="button" class="name-picker" data-replace="${e.id}" aria-label="Trocar exercício ${escapeHtml(Catalog.name(e))}"><span>${escapeHtml(Catalog.name(e))}</span><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M5 7.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          ${cat && cat.custom ? `<button type="button" class="icon-btn" data-rename-custom="${e.id}" aria-label="Renomear exercício personalizado" style="width:44px;height:auto">✎</button>` : ''}
        </div>
      </div>
      <div class="field-grid">
        <div class="field-row"><label>Pegada</label><input type="text" data-f="grip" value="${escapeHtml(e.grip)}"></div>
        <div class="field-row"><label>Séries</label><input type="number" data-f="sets" value="${e.sets}"></div>
        <div class="field-row"><label>Descanso</label><input type="text" data-f="rest" value="${escapeHtml(e.rest)}"></div>
      </div>
      <div class="field-grid">
        <div class="field-row"><label>Reps M1</label><input type="text" data-f="repsM1" value="${escapeHtml(e.reps.M1)}"></div>
        <div class="field-row"><label>Reps M2</label><input type="text" data-f="repsM2" value="${escapeHtml(e.reps.M2)}"></div>
        <div class="field-row"><label>Reps M3</label><input type="text" data-f="repsM3" value="${escapeHtml(e.reps.M3)}"></div>
      </div>
      <div class="field-row"><label>Observações</label><input type="text" data-f="notes" value="${escapeHtml(e.notes || '')}"></div>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--text-dim)">
        <input type="checkbox" data-f="isNew" ${e.isNew ? 'checked' : ''}> marcar como novo neste ciclo
      </label>
    </div>
  `;
}

function wireEditorEvents(w) {
  const wrap = document.getElementById('editor-exercises');

  wrap.querySelectorAll('.editor-ex-card').forEach((card) => {
    const exId = card.dataset.exEdit;
    const ex = w.exercises.find((x) => x.id === exId);

    card.querySelectorAll('[data-f]').forEach((input) => {
      const field = input.dataset.f;
      input.addEventListener('change', () => {
        if (field === 'isNew') ex.isNew = input.checked;
        else if (field === 'sets') ex.sets = Number(input.value) || 1;
        else if (field === 'rest') { ex.rest = input.value; ex.restSec = parseRestSeconds(input.value); }
        else if (field.startsWith('reps')) ex.reps[field.replace('reps', '')] = input.value;
        else ex[field] = input.value;
        Store.save();
        renderAll();
      });
    });

    // tocar no nome abre o seletor do catálogo para trocar o exercício desta posição
    card.querySelector('[data-replace]').addEventListener('click', () => openPicker(w.id, exId));

    const rn = card.querySelector('[data-rename-custom]');
    if (rn) rn.addEventListener('click', () => {
      const c = Catalog.get(ex.exerciseId);
      if (!c) return;
      const nn = prompt('Novo nome do exercício:', c.name_pt);
      if (nn === null || !nn.trim()) return;
      c.name_pt = nn.trim();
      Catalog.setCustom(state.customExercises);
      ex.name = c.name_pt;
      Store.save();
      renderAll();
    });

    card.querySelector('[data-del]').addEventListener('click', () => {
      if (!confirm(`Remover "${Catalog.name(ex)}" deste treino? A carga fica guardada para quando você voltar a fazer este exercício.`)) return;
      retireCell(w, ex, 'removido');
      Store.save();
      renderWorkoutsTab();
      renderHome();
    });

    card.querySelectorAll('[data-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = w.exercises.findIndex((x) => x.id === exId);
        const dir = btn.dataset.move === 'up' ? -1 : 1;
        const swapIdx = idx + dir;
        if (swapIdx < 0 || swapIdx >= w.exercises.length) return;
        [w.exercises[idx], w.exercises[swapIdx]] = [w.exercises[swapIdx], w.exercises[idx]];
        Store.save();
        renderWorkoutsTab();
        renderHome();
      });
    });
  });

  document.getElementById('add-ex-btn').addEventListener('click', () => openPicker(w.id));
}

// ---------------------------------------------------------------------------
// CALENDÁRIO
// ---------------------------------------------------------------------------
function calColor(wid) {
  if (wid === 'CARDIO') return '#22c55e';
  return (state.workouts[wid] && state.workouts[wid].color) || '#999';
}

function calLabel(wid) {
  if (wid === 'CARDIO') return 'Cardio';
  const w = state.workouts[wid];
  if (!w) return wid;
  const tag = state.tags.length > 1 ? getTag(w.tagId) : null;
  return w.name + (tag ? ' · ' + tag.name : '') + (w.archived ? ' (arquivado)' : '');
}

function logsByDate() {
  const map = {};
  for (const log of state.logs) {
    if (!map[log.dateISO]) map[log.dateISO] = [];
    map[log.dateISO].push(log);
  }
  return map;
}

function renderCalendar() {
  const wrap = document.getElementById('calendar-view');
  const year = calCursor.getFullYear();
  const month = calCursor.getMonth();
  const first = new Date(year, month, 1);
  const startDow = first.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const byDate = logsByDate();
  const todayStr = todayISO();

  const monthName = calCursor.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  let cells = '';
  for (let i = 0; i < startDow; i++) cells += '<div class="cal-day empty"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dayLogs = byDate[iso] || [];
    const dots = dayLogs.map((l) => `<span class="dot" style="background:${calColor(l.workoutId)}"></span>`).join('');
    cells += `<div class="cal-day ${iso === todayStr ? 'today' : ''}" data-day="${iso}">${d}<div class="dots">${dots}</div></div>`;
  }

  // legenda: treinos ativos + arquivados que têm registros + cardio
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  const inMonth = new Set(state.logs.filter((l) => l.dateISO.startsWith(monthPrefix)).map((l) => l.workoutId));
  const legendIds = [...allWorkoutIds().filter((id) => inMonth.has(id) || activeWorkoutIds().includes(id)), 'CARDIO'];
  const legend = legendIds.map((k) => `<div class="item"><span class="dot" style="background:${calColor(k)}"></span>${escapeHtml(calLabel(k))}</div>`).join('');

  wrap.innerHTML = `
    <div class="card">
      <div class="cal-header">
        <button class="cal-nav-btn" id="cal-prev">‹</button>
        <h2>${monthName.charAt(0).toUpperCase() + monthName.slice(1)}</h2>
        <button class="cal-nav-btn" id="cal-next">›</button>
      </div>
      <div class="cal-grid">
        ${WEEKDAY_SHORT.map((d) => `<div class="cal-dow">${d}</div>`).join('')}
        ${cells}
      </div>
      <div class="legend">${legend}</div>
      <div class="day-detail" id="day-detail"></div>
    </div>
  `;

  const go = (m) => { calCursor = new Date(year, m, 1); saveUI({ cal: `${calCursor.getFullYear()}-${String(calCursor.getMonth() + 1).padStart(2, '0')}` }); renderCalendar(); };
  document.getElementById('cal-prev').addEventListener('click', () => go(month - 1));
  document.getElementById('cal-next').addEventListener('click', () => go(month + 1));
  wrap.querySelectorAll('[data-day]').forEach((el) => el.addEventListener('click', () => showDayDetail(el.dataset.day)));

  if (calSelectedDate) showDayDetail(calSelectedDate);
}

function showDayDetail(iso) {
  calSelectedDate = iso;
  saveUI({ calSelectedDate: iso });
  const el = document.getElementById('day-detail');
  const dayLogs = (logsByDate()[iso] || []);
  if (dayLogs.length === 0) {
    el.innerHTML = `<div class="ex-meta">${formatDatePt(iso)}: nenhum registro.</div>`;
    return;
  }
  el.innerHTML = dayLogs.map((log) => {
    // findExerciseById inclui células trocadas/removidas: o histórico continua com os nomes da época
    const names = log.exerciseIds.map((id) => {
      const ex = findExerciseById(id);
      return ex ? `<div class="ex-mini">✓ ${escapeHtml(Catalog.name(ex))}</div>` : '';
    }).join('');
    return `<div style="margin-top:8px"><b>${escapeHtml(calLabel(log.workoutId))}</b>${names}</div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// EVOLUÇÃO (gráficos)
// ---------------------------------------------------------------------------
function svgPoint(x, y, d = 1) { return `${x.toFixed(d)},${y.toFixed(d)}`; }

// Linha com pontos (destaca em dourado o ponto que era o recorde até então), eixo Y com min/máx.
function buildWeightChartSVG(points) {
  const W = 320, H = 170, padL = 34, padR = 12, padT = 16, padB = 22;
  const xs = points.map((p) => new Date(p.dateISO + 'T00:00:00').getTime());
  const ys = points.map((p) => p.weight);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  let minY = Math.min(...ys), maxY = Math.max(...ys);
  if (minY === maxY) { minY -= 1; maxY += 1; }
  const pad = (maxY - minY) * 0.15;
  minY = Math.max(0, minY - pad); maxY += pad;
  const X = (t) => padL + (maxX === minX ? (W - padL - padR) / 2 : ((t - minX) / (maxX - minX)) * (W - padL - padR));
  const Y = (v) => H - padB - ((v - minY) / (maxY - minY)) * (H - padT - padB);

  let runningMax = -Infinity;
  const coords = points.map((p, i) => {
    const isPR = p.weight > runningMax;
    if (p.weight > runningMax) runningMax = p.weight;
    return { x: X(xs[i]), y: Y(p.weight), isPR, p };
  });
  const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${svgPoint(c.x, c.y)}`).join(' ');
  const area = `${line} L${svgPoint(coords.at(-1).x, H - padB)} L${svgPoint(coords[0].x, H - padB)} Z`;
  const dots = coords.map((c) => `<circle class="dot${c.isPR ? ' pr' : ''}" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${c.isPR ? 4.5 : 3}"></circle>`).join('');
  const gridY = [minY, (minY + maxY) / 2, maxY];
  const grid = gridY.map((v) => `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"></line><text x="${padL - 6}" y="${(Y(v) + 3).toFixed(1)}" text-anchor="end">${Math.round(v)}</text>`).join('');
  const firstLbl = formatDatePt(points[0].dateISO).slice(0, 5);
  const lastLbl = formatDatePt(points.at(-1).dateISO).slice(0, 5);
  const labels = `<text x="${padL}" y="${H - 4}" text-anchor="start">${firstLbl}</text>` + (points.length > 1 ? `<text x="${W - padR}" y="${H - 4}" text-anchor="end">${lastLbl}</text>` : '');

  return `<svg class="evo-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolução de peso">
    ${grid}<path class="area" d="${area}"></path><path class="line" d="${line}"></path>${dots}${labels}
  </svg>`;
}

// Barras: sessões por semana (últimas 8), separando cardio dos treinos de peso.
function buildFrequencyChartSVG(weeks) {
  const W = 320, H = 130, padL = 4, padR = 4, padT = 10, padB = 22, gap = 6;
  const max = Math.max(1, ...weeks.map((w) => w.weight + w.cardio));
  const bw = (W - padL - padR - gap * (weeks.length - 1)) / weeks.length;
  const scale = (n) => (n / max) * (H - padT - padB);
  let bars = '';
  weeks.forEach((w, i) => {
    const x = padL + i * (bw + gap);
    const hW = scale(w.weight), hC = scale(w.cardio);
    let y = H - padB;
    if (hC > 0) { bars += `<rect class="bar cardio" x="${x.toFixed(1)}" y="${(y - hC).toFixed(1)}" width="${bw.toFixed(1)}" height="${hC.toFixed(1)}" rx="2"></rect>`; y -= hC; }
    if (hW > 0) { bars += `<rect class="bar" x="${x.toFixed(1)}" y="${(y - hW).toFixed(1)}" width="${bw.toFixed(1)}" height="${hW.toFixed(1)}" rx="2"></rect>`; y -= hW; }
    const total = w.weight + w.cardio;
    if (total > 0) bars += `<text class="count" x="${(x + bw / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle">${total}</text>`;
    bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${w.label}</text>`;
  });
  return `<svg class="evo-chart evo-bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="Treinos por semana">${bars}</svg>`;
}

// Segunda-feira da semana ISO de uma data (para agrupar por semana).
function isoWeekStart(d) {
  const x = new Date(d);
  const dow = (x.getDay() + 6) % 7; // 0=segunda
  x.setDate(x.getDate() - dow);
  x.setHours(0, 0, 0, 0);
  return x;
}

function last8WeeksData() {
  const start0 = isoWeekStart(new Date());
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const start = new Date(start0); start.setDate(start.getDate() - i * 7);
    const end = new Date(start); end.setDate(end.getDate() + 7);
    weeks.push({ start, end, label: `${String(start.getDate()).padStart(2, '0')}/${String(start.getMonth() + 1).padStart(2, '0')}`, weight: 0, cardio: 0 });
  }
  for (const log of state.logs) {
    const d = new Date(log.dateISO + 'T00:00:00');
    const wk = weeks.find((w) => d >= w.start && d < w.end);
    if (!wk) continue;
    if (log.workoutId === 'CARDIO') wk.cardio++; else wk.weight++;
  }
  return weeks;
}

// Exercícios com histórico, mais recentes primeiro; nome resolvido pelo catálogo (sobrevive a trocas).
function exercisesWithHistory() {
  const byId = new Map();
  for (const h of state.weightLog) {
    const cur = byId.get(h.exerciseId);
    if (!cur || h.dateISO > cur.lastDate) byId.set(h.exerciseId, { exerciseId: h.exerciseId, lastDate: h.dateISO });
  }
  return [...byId.values()]
    .map((x) => ({ ...x, name: (Catalog.get(x.exerciseId) || {}).name_pt || x.exerciseId }))
    .sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name, 'pt'));
}

let evoExerciseId = null;

function renderEvolution() {
  const wrap = document.getElementById('evolution-view');
  const ui = readUI();
  const list = exercisesWithHistory();
  if (!evoExerciseId || !list.some((x) => x.exerciseId === evoExerciseId)) {
    evoExerciseId = (list.some((x) => x.exerciseId === ui.evoExerciseId) ? ui.evoExerciseId : null) || (list[0] && list[0].exerciseId) || null;
  }

  const weeks = last8WeeksData();
  const freqCard = `
    <div class="card">
      <h2 style="font-size:16px;margin-bottom:2px">Treinos por semana</h2>
      <p class="ex-meta" style="margin-bottom:4px">Últimas 8 semanas, contando treinos de peso e cardio.</p>
      ${buildFrequencyChartSVG(weeks)}
      <div class="evo-legend">
        <div class="item"><span class="dot" style="background:var(--accent)"></span>Treino de peso</div>
        <div class="item"><span class="dot" style="background:var(--success)"></span>Cardio</div>
      </div>
    </div>`;

  let weightCard;
  if (!list.length) {
    weightCard = `<div class="card"><h2 style="font-size:16px;margin-bottom:6px">Peso por exercício</h2>
      <div class="empty-state">Ainda sem histórico. Registre pesos nos exercícios (aba Hoje) para ver a evolução aqui — cada dia com peso registrado vira um ponto no gráfico.</div></div>`;
  } else {
    const points = state.weightLog.filter((h) => h.exerciseId === evoExerciseId).sort((a, b) => a.dateISO.localeCompare(b.dateISO));
    const first = points[0].weight, last = points.at(-1).weight, best = Math.max(...points.map((p) => p.weight));
    const diff = last - first;
    const diffTxt = points.length > 1 ? `${diff > 0 ? '+' : ''}${diff.toFixed(1)} kg desde o 1º registro` : 'só 1 registro ainda';
    weightCard = `
      <div class="card">
        <h2 style="font-size:16px;margin-bottom:8px">Peso por exercício</h2>
        <div class="evo-select-row"><select id="evo-exercise-select" aria-label="Escolher exercício">
          ${list.map((x) => `<option value="${escapeHtml(x.exerciseId)}" ${x.exerciseId === evoExerciseId ? 'selected' : ''}>${escapeHtml(x.name)}</option>`).join('')}
        </select></div>
        ${buildWeightChartSVG(points)}
        <div class="evo-stats">
          <div class="evo-stat"><div class="value tnum">${last} kg</div><div class="label">Atual</div></div>
          <div class="evo-stat"><div class="value tnum">${best} kg</div><div class="label">Recorde</div></div>
          <div class="evo-stat"><div class="value tnum">${points.length}</div><div class="label">Registros</div></div>
        </div>
        <p class="ex-meta" style="margin-top:6px">${diffTxt}</p>
      </div>`;
  }

  wrap.innerHTML = weightCard + freqCard;

  const sel = document.getElementById('evo-exercise-select');
  if (sel) sel.addEventListener('change', () => { evoExerciseId = sel.value; saveUI({ evoExerciseId }); renderEvolution(); });
}

// ---------------------------------------------------------------------------
// AJUSTES
// ---------------------------------------------------------------------------
function renderSettings() {
  const info = currentWeekInfo(state.settings);
  document.getElementById('settings-summary').textContent =
    `Semana ${info.weekNum}/12 · ${info.mesoKey}${info.isDeload ? ' (deload)' : ''}`;
  document.getElementById('cycle-start-input').value = state.settings.cycleStartDate;
  document.getElementById('meso-override-select').value = state.settings.mesoOverride || 'auto';
  renderCatalogStatus();
}

function wireSettingsView() {
  document.getElementById('cycle-start-input').addEventListener('change', (e) => {
    state.settings.cycleStartDate = e.target.value || todayISO();
    Store.save();
    renderAll();
  });
  document.getElementById('meso-override-select').addEventListener('change', (e) => {
    state.settings.mesoOverride = e.target.value === 'auto' ? null : e.target.value;
    Store.save();
    renderAll();
  });
  document.getElementById('reset-data-btn').addEventListener('click', () => {
    if (!confirm('Isso vai apagar todos os pesos, histórico e edições e voltar ao padrão. Tem certeza?')) return;
    Store.reset();
    state = Store.data;
    Catalog.setCustom(state.customExercises);
    editorWorkoutId = null;
    editTagId = null; libOpenTag = undefined; libOpenWorkout = null;
    renderAll();
    showToast('Dados resetados.');
  });
  wireTimerControls();
}

// ---------------------------------------------------------------------------
// EXPORTAR / IMPORTAR
// ---------------------------------------------------------------------------
function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportWeightsCSV() {
  const rows = [['Treino', 'Exercicio', 'Peso (kg)', 'Atualizado em', 'ID do catalogo']];
  for (const id of allWorkoutIds()) {
    const w = state.workouts[id];
    for (const e of w.exercises) {
      rows.push([calLabel(id), Catalog.name(e), e.weight || '', e.weightUpdatedAt ? formatDatePt(e.weightUpdatedAt) : '', e.exerciseId || '']);
    }
  }
  const csv = '﻿' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  downloadFile(`pesos-treino-${todayISO()}.csv`, csv, 'text/csv;charset=utf-8');
  showToast('CSV exportado.');
}

function exportBackupJSON() {
  downloadFile(`backup-treino-${todayISO()}.json`, JSON.stringify(state, null, 2), 'application/json');
  showToast('Backup exportado.');
}

function importBackupJSON(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (parsed.treinos) throw new Error('este é um treino, não um backup. Use Treinos → Biblioteca → Importar treino.');
      if (!parsed.workouts) throw new Error('formato inválido');
      if (!confirm('Restaurar este backup SUBSTITUI tudo: treinos, histórico e cargas. Para só somar os treinos dele, cancele e use Treinos → Biblioteca → Importar treino. Substituir?')) return;
      Store.replaceAll(parsed);
      state = Store.data;
      Catalog.setCustom(state.customExercises);
      editorWorkoutId = null;
      editTagId = null; libOpenTag = undefined; libOpenWorkout = null;
      unifySharedLoads();
      renderAll();
      showToast('Backup importado!');
      maybeOfferMigration();
    } catch (e) {
      alert('Não foi possível importar esse arquivo: ' + e.message);
    }
  };
  reader.readAsText(file);
}

function wireExportView() {
  document.getElementById('export-csv-btn').addEventListener('click', exportWeightsCSV);
  document.getElementById('export-json-btn').addEventListener('click', exportBackupJSON);
  document.getElementById('import-json-input').addEventListener('change', (e) => {
    if (e.target.files[0]) importBackupJSON(e.target.files[0]);
    e.target.value = '';
  });
}

// ---------------------------------------------------------------------------
// GUIA DE EXECUÇÃO: seta na célula do exercício (mídia só é criada/baixada ao abrir)
// ---------------------------------------------------------------------------
const expandedMedia = new Set(); // ids de exercício com o painel aberto (só na sessão)
const MEDIA_STEP_S = 0.8;        // tempo de cada foto no loop
const MEDIA_FALLBACK = (msg) => `<div class="media-fallback">${msg}</div>`;

function mediaPanelHTML(exId, cat) {
  const media = [...(cat.media || [])].sort((a, b) => a.sort_order - b.sort_order);
  const video = media.find((m) => m.type === 'video');
  const gif = media.find((m) => m.type === 'gif');
  const imgs = media.filter((m) => m.type === 'image').slice(0, 4);
  const alt = escapeHtml(cat.name_pt);
  let body;
  if (video) {
    body = `<div class="media-frame"><video controls playsinline preload="metadata" src="${escapeHtml(video.url)}" aria-label="${alt}"></video></div>`;
  } else if (gif) {
    body = `<div class="media-frame"><img src="${escapeHtml(gif.url)}" alt="${alt}" decoding="async"></div>`;
  } else if (imgs.length === 1) {
    body = `<div class="media-frame"><img src="${escapeHtml(imgs[0].url)}" alt="${alt}" decoding="async"></div>`;
  } else if (imgs.length > 1) {
    const n = imgs.length;
    body = `<div class="media-frame media-loop" style="--kf:mediaLoop${n};--dur:${(n * MEDIA_STEP_S).toFixed(1)}s">` +
      imgs.map((m, i) => `<img src="${escapeHtml(m.url)}" alt="${alt} — posição ${i + 1} de ${n}" decoding="async" style="--i:${i}">`).join('') + '</div>';
  } else {
    body = MEDIA_FALLBACK('Ainda não há foto ou vídeo para este exercício.');
  }
  const first = media[0];
  const cap = [cat.muscle_primary, cat.equipment].filter(Boolean).map(escapeHtml).join(' · ') +
    (first ? ` · fonte: ${escapeHtml(first.source.split(' · ')[0])}, ${escapeHtml(first.license)}` : '');
  return `<div class="ex-media" id="media-${exId}">${body}<div class="media-cap">${cap}</div></div>`;
}

function toggleMedia(btn, set = expandedMedia, prefix = '') {
  const exId = btn.dataset.mediaToggle;
  const ex = findExerciseById(exId);
  const cat = ex && ex.exerciseId ? Catalog.get(ex.exerciseId) : null;
  if (!cat) return;
  const open = !set.has(exId);
  if (open) set.add(exId); else set.delete(exId);
  btn.setAttribute('aria-expanded', String(open));
  const row = btn.closest('.exercise-row');
  row.querySelector('.ex-media')?.remove();
  if (open) row.querySelector('.ex-head').insertAdjacentHTML('afterend', mediaPanelHTML(prefix + exId, cat));
}

function wireMediaFallback() {
  // 'error' não borbulha: escuta na captura. Sem rede e sem cache -> mensagem em vez de imagem quebrada.
  for (const id of ['home-view', 'workouts-view']) {
    document.getElementById(id).addEventListener('error', (ev) => {
      const frame = ev.target.closest && ev.target.closest('.media-frame');
      if (frame) frame.outerHTML = MEDIA_FALLBACK('Não foi possível carregar a mídia agora. Depois de aberta uma vez com internet, ela fica disponível offline.');
    }, true);
  }
}

// ---------------------------------------------------------------------------
// SELETOR DE EXERCÍCIOS (tela de treinos > adicionar exercício)
// ---------------------------------------------------------------------------
let pickerWid = null;
let pickerReplaceId = null; // id da célula que está sendo trocada (null = adicionando)
let pickerOnPick = null; // só devolve o exercício escolhido, sem mexer em treino (importação)
let pickerTimer = null;

// Quanto cada exercício do catálogo já foi usado: aparece em treinos + em registros do calendário.
function usageCounts() {
  const all = Object.values(state.workouts).flatMap((w) => w.exercises);
  const u = {};
  for (const e of all) if (e.exerciseId) u[e.exerciseId] = (u[e.exerciseId] || 0) + 1;
  const local = Object.fromEntries(allCells().map((e) => [e.id, e]));
  for (const l of state.logs) {
    for (const id of l.exerciseIds) {
      const e = local[id];
      if (e && e.exerciseId) u[e.exerciseId] = (u[e.exerciseId] || 0) + 1;
    }
  }
  return u;
}

function fillSelect(sel, values, allLabel) {
  sel.innerHTML = (allLabel ? `<option value="">${allLabel}</option>` : '') +
    values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
}

function openPicker(wid, replaceId, onPick) {
  pickerWid = wid;
  pickerOnPick = onPick || null;
  document.getElementById('picker-custom').hidden = !!pickerOnPick;
  pickerReplaceId = replaceId || null;
  document.getElementById('picker-title').textContent = pickerOnPick ? 'Escolher equivalente' : (pickerReplaceId ? 'Trocar exercício' : 'Adicionar exercício');
  fillSelect(document.getElementById('picker-muscle'), Catalog.muscles(), 'Todos os músculos');
  fillSelect(document.getElementById('picker-equip'), Catalog.equipments(), 'Todo equipamento');
  document.getElementById('picker-q').value = '';
  document.getElementById('picker-list-view').hidden = false;
  document.getElementById('picker-form-view').hidden = true;
  document.getElementById('picker').hidden = false;
  renderPickerList();
  document.getElementById('picker-q').focus();
}

function closePicker() {
  document.getElementById('picker').hidden = true;
  pickerWid = null;
  pickerReplaceId = null;
  pickerOnPick = null;
  document.getElementById('add-ex-btn')?.focus();
}

function renderPickerList() {
  const q = document.getElementById('picker-q').value;
  const muscle = document.getElementById('picker-muscle').value;
  const equipment = document.getElementById('picker-equip').value;
  const list = document.getElementById('picker-list');
  const count = document.getElementById('picker-count');
  if (!Catalog.ready && Catalog.all().length === 0) {
    count.textContent = '';
    list.innerHTML = '<div class="picker-empty">Catálogo indisponível agora (sem conexão). Você ainda pode criar um exercício personalizado abaixo.</div>';
    return;
  }
  const results = Catalog.search({ q, muscle, equipment, usage: usageCounts() });
  const inWorkout = new Set((state.workouts[pickerWid]?.exercises || []).map((e) => e.exerciseId).filter(Boolean));
  const filtered = q.trim() || muscle || equipment;
  const currentId = pickerReplaceId ? ((findExerciseById(pickerReplaceId) || {}).exerciseId || null) : null;
  count.textContent = `${results.length} exercício${results.length === 1 ? '' : 's'}${filtered ? '' : ' · os que você mais usa vêm primeiro'}`;
  if (results.length === 0) {
    list.innerHTML = `<div class="picker-empty">Nada encontrado${q.trim() ? ' para “' + escapeHtml(q.trim()) + '”' : ''}.` +
      (pickerOnPick ? '</div>' : `<br><button type="button" class="btn-secondary" data-create-from-query>＋ Criar “${escapeHtml(q.trim() || 'novo exercício')}”</button></div>`);
    return;
  }
  list.innerHTML = results.map((ex) => `
    <button type="button" class="picker-item" data-pick-ex="${escapeHtml(ex.id)}">
      ${ex.thumb ? `<img class="picker-thumb" src="${escapeHtml(ex.thumb)}" alt="" loading="lazy" decoding="async">` : '<span class="picker-thumb" aria-hidden="true">🏋️</span>'}
      <span class="picker-body">
        <span class="picker-name">${escapeHtml(ex.name_pt)}${ex.id === currentId ? '<span class="picker-tag in">atual</span>' : (inWorkout.has(ex.id) ? '<span class="picker-tag in">no treino</span>' : '')}${ex.custom ? '<span class="picker-tag cus">personalizado</span>' : ''}</span>
        <span class="picker-meta" style="display:block">${escapeHtml(ex.muscle_primary || '')} · ${escapeHtml(ex.equipment || '')}</span>
      </span>
    </button>`).join('');
}

// Diálogo simples com várias escolhas (o confirm() nativo só tem duas). Fechar/cancelar => null.
function askChoice({ title, text, options }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('choice-modal');
    const box = document.getElementById('choice-buttons');
    document.getElementById('choice-title').textContent = title;
    document.getElementById('choice-text').textContent = text;
    box.innerHTML = options.map((o, i) => `<button type="button" class="${o.primary ? 'btn-primary' : 'btn-secondary'}" data-choice="${i}" style="width:100%;margin-top:8px">${escapeHtml(o.label)}</button>`).join('')
      + '<button type="button" class="btn-secondary" data-choice="cancel" style="width:100%;margin-top:8px;border-style:dashed">Cancelar</button>';
    const done = (v) => { modal.hidden = true; box.onclick = null; modal.onclick = null; resolve(v); };
    box.onclick = (ev) => {
      const b = ev.target.closest('[data-choice]');
      if (b) done(b.dataset.choice === 'cancel' ? null : options[Number(b.dataset.choice)].value);
    };
    modal.onclick = (ev) => { if (ev.target === modal) done(null); };
    modal.hidden = false;
  });
}

function scrollToLastEditorCard() {
  const cards = document.querySelectorAll('#editor-exercises .editor-ex-card');
  if (cards.length) cards[cards.length - 1].scrollIntoView({ block: 'center' });
}

async function pickExercise(catalogId) {
  const cat = Catalog.get(catalogId);
  if (cat && pickerOnPick) { const done = pickerOnPick; closePicker(); done(cat); return; }
  const w = state.workouts[pickerWid];
  if (!cat || !w) return;
  if (pickerReplaceId) return replaceExercise(w, pickerReplaceId, cat);

  const mem = state.weightMemory[cat.id];
  const cell = newCell(cat);
  const restored = mem && hasWeight(mem);
  if (mem) applyMemory(cell, mem);
  w.exercises.push(cell);
  Store.save();
  closePicker();
  renderWorkoutsTab();
  renderHome();
  showToast(`“${cat.name_pt}” adicionado ao ${w.name}.${restored ? ' Carga anterior restaurada: ' + mem.weight + ' kg.' : ''}`);
  scrollToLastEditorCard();
}

// Troca o exercício de uma posição do treino, sem perder nada:
// a carga do antigo vai para a memória, a célula antiga fica no histórico (calendário) e a nova pode receber
// a carga salva do novo exercício, a carga atual ou começar do zero.
async function replaceExercise(w, cellId, cat) {
  const idx = w.exercises.findIndex((e) => e.id === cellId);
  if (idx < 0) return closePicker();
  const old = w.exercises[idx];
  if (old.exerciseId === cat.id) return closePicker();

  const mem = state.weightMemory[cat.id];
  const memHas = !!mem && hasWeight(mem);
  const cur = hasWeight(old);
  // carga é compartilhada: se o exercício escolhido já tem uma, é ela que vale em qualquer treino
  let choice = 'clear';
  if (memHas) {
    choice = 'memory';
  } else if (cur) {
    choice = await askChoice({
      title: 'Manter a carga?',
      text: `Manter ${old.weight} kg${old.bestWeight != null ? ' e o recorde' : ''} em “${cat.name_pt}”? A carga de “${Catalog.name(old)}” fica guardada para quando você voltar a ele.`,
      options: [
        { label: 'Manter a carga', value: 'keep', primary: true },
        { label: 'Começar sem carga', value: 'clear' },
      ],
    });
  }
  if (choice === null) return; // cancelou: nada é trocado

  const cell = newCell(cat, old);
  if (choice === 'memory') applyMemory(cell, mem);
  else if (choice === 'keep') { cell.weight = old.weight; cell.bestWeight = old.bestWeight; cell.weightUpdatedAt = old.weightUpdatedAt; }

  rememberWeight(old);
  w.exercises[idx] = cell; // mesma posição do treino
  state.retiredExercises.push({ ...old, retiredAt: todayISO(), retiredFrom: w.id, retiredReason: 'trocado', replacedBy: cell.id });
  if (choice === 'keep') syncLoads(cell);
  rememberWeight(cell);
  Store.save();
  closePicker();
  renderWorkoutsTab();
  renderHome();
  const extra = choice === 'memory' ? ` Carga salva restaurada: ${cell.weight} kg.` : (choice === 'keep' ? ` Carga mantida: ${cell.weight} kg.` : '');
  showToast(`Trocado por “${cat.name_pt}”.${extra}`);
}

function showCustomForm(prefill) {
  fillSelect(document.getElementById('custom-muscle'), [...new Set([...Catalog.muscles(), 'outro'])]);
  fillSelect(document.getElementById('custom-equip'), [...new Set([...Catalog.equipments(), 'outro'])]);
  document.getElementById('custom-name').value = prefill || '';
  document.getElementById('picker-list-view').hidden = true;
  document.getElementById('picker-form-view').hidden = false;
  document.getElementById('custom-name').focus();
}

function saveCustomExercise() {
  const name = document.getElementById('custom-name').value.trim();
  if (!name) { document.getElementById('custom-name').focus(); return; }
  const dup = Catalog.findByName(name);
  if (dup && confirm(`Já existe “${dup.name_pt}” no catálogo. Usar o existente?`)) {
    pickExercise(dup.id);
    return;
  }
  const c = Catalog.makeCustom({
    name_pt: name,
    muscle_primary: document.getElementById('custom-muscle').value,
    equipment: document.getElementById('custom-equip').value,
  });
  state.customExercises.push(c);
  Catalog.setCustom(state.customExercises);
  Store.save();
  pickExercise(c.id);
}

function wirePicker() {
  const $ = (id) => document.getElementById(id);
  $('picker-close').addEventListener('click', closePicker);
  $('picker-form-close').addEventListener('click', closePicker);
  $('picker').addEventListener('click', (ev) => { if (ev.target.id === 'picker') closePicker(); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$('picker').hidden) closePicker(); });
  $('picker-q').addEventListener('input', () => { clearTimeout(pickerTimer); pickerTimer = setTimeout(renderPickerList, 80); });
  $('picker-muscle').addEventListener('change', renderPickerList);
  $('picker-equip').addEventListener('change', renderPickerList);
  $('picker-list').addEventListener('click', (ev) => {
    const item = ev.target.closest('[data-pick-ex]');
    if (item) return pickExercise(item.dataset.pickEx);
    if (ev.target.closest('[data-create-from-query]')) showCustomForm($('picker-q').value.trim());
  });
  $('picker-custom').addEventListener('click', () => showCustomForm($('picker-q').value.trim()));
  $('custom-back').addEventListener('click', () => {
    $('picker-form-view').hidden = true;
    $('picker-list-view').hidden = false;
    $('picker-q').focus();
  });
  $('custom-save').addEventListener('click', saveCustomExercise);
  $('custom-name').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') saveCustomExercise(); });
}

// ---------------------------------------------------------------------------
// CATÁLOGO: carregamento, migração (com backup obrigatório) e armazenamento persistente
// ---------------------------------------------------------------------------
let storagePersisted = null;

async function initCatalog() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      storagePersisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
    }
  } catch (e) { storagePersisted = null; }
  await Catalog.load();
  seedWeightMemory();
  seedWeightHistory();
  renderAll();
  maybeOfferMigration();
}

function linkedCount() {
  return Object.values(state.workouts).flatMap((w) => w.exercises).filter((e) => e.exerciseId).length;
}

function renderCatalogStatus() {
  const total = Object.values(state.workouts).flatMap((w) => w.exercises).length;
  document.getElementById('catalog-status').textContent = Catalog.ready
    ? `${linkedCount()} de ${total} exercícios vinculados ao catálogo (${Object.keys(Catalog.byId).length} disponíveis` +
      `${state.customExercises.length ? ', ' + state.customExercises.length + ' personalizados' : ''}).`
    : 'Catálogo indisponível agora (sem conexão); usando os nomes salvos.';
  document.getElementById('persist-status').textContent = storagePersisted === null
    ? 'Armazenamento protegido: não suportado neste navegador.'
    : `Armazenamento protegido contra limpeza automática: ${storagePersisted ? 'sim' : 'não'}.`;
  document.getElementById('undo-migration-btn').hidden = linkedCount() === 0;
}

function maybeOfferMigration() {
  if (!Catalog.ready || state.settings.catalogOptOut) return;
  const { pending } = Catalog.plan(state);
  if (pending.length === 0) return;
  document.getElementById('migrate-count').textContent = pending.length;
  document.getElementById('migrate-modal').hidden = false;
}

function runMigration() {
  // 1) cópia de segurança no próprio navegador (falhou? não migra)
  try {
    localStorage.setItem(CATALOG_SNAPSHOT_KEY, localStorage.getItem(STORAGE_KEY) || '');
  } catch (e) {
    alert('Não foi possível criar a cópia de segurança; nada foi alterado.');
    return;
  }
  // 2) backup em arquivo, antes de qualquer alteração
  exportBackupJSON();
  // 3) vínculo por id (aborta sozinho se qualquer outro dado mudar)
  try {
    const rep = Catalog.apply(state);
    unifySharedLoads();
    seedWeightMemory();
    seedWeightHistory();
    Store.save();
    showToast(`${rep.linked} exercícios vinculados ao catálogo.`);
  } catch (e) {
    alert('Migração cancelada: ' + e.message);
  }
  document.getElementById('migrate-modal').hidden = true;
  renderAll();
}

function wireMigration() {
  document.getElementById('migrate-go').addEventListener('click', runMigration);
  document.getElementById('migrate-later').addEventListener('click', () => {
    document.getElementById('migrate-modal').hidden = true;
  });
  document.getElementById('undo-migration-btn').addEventListener('click', () => {
    if (!confirm('Remover só o vínculo com o catálogo? Nomes antigos, pesos e histórico continuam como estão.')) return;
    const n = Catalog.revert(state);
    state.settings.catalogOptOut = true;
    Store.save();
    renderAll();
    showToast(`Vínculo removido de ${n} exercícios.`);
  });
}

document.addEventListener('DOMContentLoaded', boot);
