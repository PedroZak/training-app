'use strict';
// Importar treinos por JSON (Treinos > Biblioteca). Só SOMA: cria uma tag nova com treinos novos.
// Nunca altera treinos, histórico nem cargas existentes (conferido em addImportedTag antes de salvar).
// Aceita dois formatos:
//   1. modelo "meu-treino" (chave `treinos`), gerado por IA com as instruções do app;
//   2. backup do app (chave `workouts`): aproveita só os treinos, sem histórico nem cargas.

const IMPORT_MAX = { chars: 2000000, workouts: 26, exercises: 60 };

// ---------------------------------------------------------------------------
// Leitura e validação (funções puras: não tocam no estado nem na tela)
// ---------------------------------------------------------------------------
const TreinoImport = {
  // Aceita o JSON puro ou no meio da resposta de uma IA (cercas de código, texto em volta, aspas curvas).
  extractJSON(text) {
    const raw = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!raw) throw new Error('Envie um arquivo ou cole o JSON.');
    if (raw.length > IMPORT_MAX.chars) throw new Error('Arquivo grande demais para ser um treino.');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('Não encontrei um JSON nesse texto. Ele começa com { e termina com }.');
    const body = raw.slice(start, end + 1);
    for (const candidate of [body, body.replace(/[“”]/g, '"')]) {
      try { return JSON.parse(candidate); } catch (e) { /* tenta a próxima forma */ }
    }
    throw new Error('O JSON está incompleto ou com erro de digitação. Se veio de uma IA, peça para ela gerar de novo.');
  },

  text(v, max) { return v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim().slice(0, max); },

  first(o, ...keys) {
    for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
    return undefined;
  },

  reps(v) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const val = (k) => this.text(this.first(v, k, k.toLowerCase()), 20);
      const any = val('M1') || val('M2') || val('M3');
      return any ? { M1: val('M1') || any, M2: val('M2') || any, M3: val('M3') || any } : null;
    }
    const t = this.text(v, 20).replace(/\s*(reps?|repeti[cç][oõ]es)\.?$/i, '');
    return t ? { M1: t, M2: t, M3: t } : null;
  },

  exercise(e, where, errors) {
    if (typeof e === 'string') e = { nome: e };
    if (!e || typeof e !== 'object') { errors.push(`${where}: formato não reconhecido.`); return null; }
    const name = this.text(this.first(e, 'nome', 'name'), 80);
    if (!name) { errors.push(`${where}: falta o nome.`); return null; }
    const rawSets = this.first(e, 'series', 'séries', 'sets');
    let sets = 3;
    if (rawSets !== undefined) {
      sets = typeof rawSets === 'object' ? NaN : parseInt(rawSets, 10);
      if (!Number.isInteger(sets) || sets < 1 || sets > 20) { errors.push(`${where} (${name}): séries precisa ser um número de 1 a 20.`); return null; }
    }
    const rawReps = this.reps(this.first(e, 'reps', 'repeticoes', 'repetições'));
    let rest = this.text(this.first(e, 'descanso', 'rest'), 20);
    if (/^\d+$/.test(rest)) rest += 's';
    return {
      name, sets,
      reps: rawReps || { M1: '10-12', M2: '10-12', M3: '10-12' },
      rest: rest || '60-90s',
      grip: this.text(this.first(e, 'pegada', 'grip'), 40) || '—',
      notes: this.text(this.first(e, 'obs', 'observacao', 'observação', 'notes'), 200),
      sourceId: this.text(e.exerciseId, 80),
      defaulted: rawSets === undefined || !rawReps, // séries/reps não vieram: usa o padrão e avisa na prévia
    };
  },

  workouts(list, errors) {
    if (list.length > IMPORT_MAX.workouts) { errors.push(`São ${list.length} treinos; o máximo é ${IMPORT_MAX.workouts}.`); return []; }
    const used = new Set();
    const free = () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((l) => !used.has(l));
    const out = [];
    list.forEach((w, i) => {
      if (!w || typeof w !== 'object') { errors.push(`Treino ${i + 1}: formato não reconhecido.`); return; }
      let label = this.text(this.first(w, 'letra', 'label'), 3).toUpperCase();
      if (!label || used.has(label)) label = free();
      used.add(label);
      const exs = this.first(w, 'exercicios', 'exercícios', 'exercises');
      if (!Array.isArray(exs) || !exs.length) { errors.push(`Treino ${label}: não tem exercícios.`); return; }
      if (exs.length > IMPORT_MAX.exercises) { errors.push(`Treino ${label}: ${exs.length} exercícios; o máximo é ${IMPORT_MAX.exercises}.`); return; }
      const color = this.text(w.color, 7);
      out.push({
        label,
        subtitle: this.text(this.first(w, 'subtitle', 'nome', 'foco'), 60).replace(/^treino\s+\w{1,2}$/i, ''),
        warmup: this.text(this.first(w, 'aquecimento', 'warmup'), 120),
        color: /^#[0-9a-f]{6}$/i.test(color) ? color : null,
        exercises: exs.map((e, j) => this.exercise(e, `Treino ${label}, exercício ${j + 1}`, errors)).filter(Boolean),
      });
    });
    return out;
  },

  // => { kind: 'modelo'|'backup', plans: [{ name, workouts }] }. Qualquer erro cancela tudo (nada pela metade).
  parse(text) {
    const d = this.extractJSON(text);
    const errors = [];
    let kind, plans;
    if (Array.isArray(d.treinos)) {
      kind = 'modelo';
      plans = [{ name: this.text(this.first(d, 'nome', 'name'), 40), workouts: this.workouts(d.treinos, errors) }];
    } else if (d.workouts && typeof d.workouts === 'object') {
      kind = 'backup';
      const byId = d.workouts;
      const order = Array.isArray(d.workoutOrder) ? d.workoutOrder.filter((id) => byId[id]) : [];
      const ids = [...new Set([...order, ...Object.keys(byId)])];
      const tags = (Array.isArray(d.tags) ? d.tags : []).filter((t) => t && t.id);
      const groups = tags.length
        ? [...tags].sort((a, b) => (b.id === d.activeTagId) - (a.id === d.activeTagId)).map((t) => ({ name: t.name, ids: ids.filter((id) => byId[id].tagId === t.id) }))
        : [{ name: '', ids }];
      plans = groups
        .map((g) => ({ name: this.text(g.name, 40), list: g.ids.map((id) => byId[id]).filter((w) => w && !w.archived && (w.exercises || []).length).map((w) => ({ ...w, label: w.label || w.id })) }))
        .filter((g) => g.list.length)
        .map((g) => ({ name: g.name, workouts: this.workouts(g.list, errors) }));
    } else {
      throw new Error('Esse JSON não é um treino: falta a lista "treinos". Use “Copiar instruções para IA” para gerar no formato certo.');
    }
    if (errors.length) throw new Error(errors.slice(0, 5).join('\n') + (errors.length > 5 ? `\n…e mais ${errors.length - 5}.` : ''));
    if (!plans.length || !plans[0].workouts.length) throw new Error('Nenhum treino com exercícios nesse arquivo.');
    return { kind, plans };
  },

  // Exercício do arquivo -> catálogo. Só vincula sozinho com nome exato; parecido vira sugestão para a pessoa decidir.
  match(ex) {
    if (ex.sourceId && Catalog.get(ex.sourceId)) return { cat: Catalog.get(ex.sourceId) };
    const n = Catalog.norm(ex.name);
    const mapped = Object.keys(Catalog.map).find((k) => Catalog.norm(k) === n);
    const exact = (mapped && Catalog.get(Catalog.map[mapped])) || Catalog.findByName(ex.name);
    if (exact) return { cat: exact };
    const base = ex.name.replace(/\([^)]*\)/g, ' ').trim();
    if (!Catalog.norm(base)) return { cat: null, suggestion: null };
    return { cat: null, suggestion: Catalog.findByName(base) || Catalog.search({ q: base })[0] || null };
  },

  instructions() {
    const names = Object.values(Catalog.byId).map((e) => e.name_pt).sort((a, b) => a.localeCompare(b, 'pt'));
    return `Converta o treino que vou enviar (texto, foto ou PDF) para o JSON abaixo, usado pelo meu app de treino.

Regras:
- Responda somente com o JSON válido, sem comentários.
- "nome" do exercício: se ele existir na LISTA DE EXERCÍCIOS, copie o nome exatamente como está lá. Se não existir, mantenha o nome original em português. Não troque por outro exercício diferente.
- "series": número inteiro. "reps": texto, como "8-10", "15" ou "Falha". "descanso": texto, como "90s" ou "60-90s".
- "pegada" e "obs" são opcionais: use "" quando não houver. Bi-set, drop-set, cadência e carga sugerida vão em "obs".
- Se as repetições mudarem por fase do ciclo, "reps" pode ser {"M1": "10-12", "M2": "8-10", "M3": "6-8"}.
- Mantenha a ordem dos treinos e dos exercícios. Não invente exercícios, séries nem repetições: se faltar alguma informação, me pergunte antes.

Formato:
{
  "tipo": "meu-treino",
  "versao": 1,
  "nome": "Nome do plano",
  "treinos": [
    {
      "letra": "A",
      "nome": "Peito e tríceps",
      "aquecimento": "",
      "exercicios": [
        { "nome": "Supino reto com barra", "series": 4, "reps": "8-10", "descanso": "90s", "pegada": "", "obs": "" }
      ]
    }
  ]
}

LISTA DE EXERCÍCIOS:
${names.join('\n')}

Meu treino:
`;
  },
};

// ---------------------------------------------------------------------------
// Gravação: tag nova + treinos novos
// ---------------------------------------------------------------------------
// Carga que o app já tem para o exercício (a mais recente entre os treinos; senão, a memória).
function knownLoad(exerciseId) {
  const cells = Object.values(state.workouts).flatMap((w) => w.exercises).filter((c) => c.exerciseId === exerciseId && hasWeight(c));
  cells.sort((a, b) => String(b.weightUpdatedAt || '').localeCompare(String(a.weightUpdatedAt || '')));
  return cells[0] || state.weightMemory[exerciseId] || null;
}

function addImportedTag(name, workouts) {
  const before = JSON.stringify(state);
  const old = JSON.parse(before);
  try {
    const customs = new Map(); // mesmo nome repetido no arquivo = um só personalizado
    const tag = newTag(name);
    workouts.forEach((w, i) => {
      const id = uid('wk');
      state.workouts[id] = {
        id, tagId: tag.id, label: w.label, name: `Treino ${w.label}`, subtitle: w.subtitle,
        color: w.color || WORKOUT_COLORS[i % WORKOUT_COLORS.length], warmup: w.warmup,
        lastPerformedAt: null, archived: false,
        exercises: w.exercises.map((ex) => {
          let cat = ex.cat;
          if (!cat) {
            const key = Catalog.norm(ex.name) || ex.name;
            if (!customs.has(key)) {
              const c = Catalog.makeCustom({ name_pt: ex.name });
              state.customExercises.push(c);
              customs.set(key, c);
            }
            cat = customs.get(key);
          }
          const cell = {
            ...newCell(cat), grip: ex.grip, sets: ex.sets, reps: { ...ex.reps },
            rest: ex.rest, restSec: parseRestSeconds(ex.rest), notes: ex.notes, isNew: false,
          };
          const mem = knownLoad(cat.id);
          if (mem) applyMemory(cell, mem);
          return cell;
        }),
      };
      state.workoutOrder.push(id);
    });

    // Prova de que só somou: tudo que existia continua idêntico.
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const intact = Object.keys(old).every((k) => {
      if (k === 'workouts') return Object.keys(old.workouts).every((id) => same(old.workouts[id], state.workouts[id]));
      if (['tags', 'workoutOrder', 'customExercises'].includes(k)) return same(old[k], state[k].slice(0, old[k].length));
      return same(old[k], state[k]);
    });
    if (!intact) throw new Error('a importação alteraria dados existentes');
    Store.save();
    if (localStorage.getItem(STORAGE_KEY) !== JSON.stringify(state)) throw new Error('não há espaço para salvar neste aparelho');
    Catalog.setCustom(state.customExercises);
    return tag;
  } catch (e) {
    Store.replaceAll(JSON.parse(before));
    state = Store.data;
    Catalog.setCustom(state.customExercises);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Tela
// ---------------------------------------------------------------------------
let importData = null; // { kind, plans, index }

function openImport() {
  importData = null;
  document.getElementById('import-text').value = '';
  showImportStep('input');
  document.getElementById('import-sheet').hidden = false;
}

function closeImport() {
  importData = null;
  document.getElementById('import-sheet').hidden = true;
}

function showImportStep(step) {
  document.getElementById('import-input-view').hidden = step !== 'input';
  document.getElementById('import-preview-view').hidden = step !== 'preview';
  showImportError('');
}

function showImportError(msg) {
  const box = document.getElementById('import-error');
  box.textContent = msg;
  box.hidden = !msg;
}

function previewImport(text, fileName) {
  try {
    if (!Catalog.ready) throw new Error('O catálogo ainda não carregou. Abra o app com internet e tente de novo.');
    const parsed = TreinoImport.parse(text);
    for (const p of parsed.plans) for (const w of p.workouts) for (const ex of w.exercises) Object.assign(ex, TreinoImport.match(ex));
    importData = { ...parsed, index: 0 };
    const fallback = String(fileName || '').replace(/\.[^.]+$/, '').trim().slice(0, 40);
    importData.plans.forEach((p) => { if (!p.name) p.name = fallback || 'Treino importado'; });
    showImportStep('preview');
    renderImportPreview(true);
    document.getElementById('import-body').scrollTop = 0;
  } catch (e) {
    showImportError(e.message);
  }
}

function renderImportPreview(resetName) {
  const plan = importData.plans[importData.index];
  const all = plan.workouts.flatMap((w) => w.exercises);
  const out = all.filter((e) => !e.cat).length;
  const defaulted = all.filter((e) => e.defaulted).length;
  const sel = document.getElementById('import-plan-row');
  sel.hidden = importData.plans.length < 2;
  document.getElementById('import-plan').innerHTML = importData.plans.map((p, i) => `<option value="${i}" ${i === importData.index ? 'selected' : ''}>${escapeHtml(p.name)} (${plural(p.workouts.length, 'treino')})</option>`).join('');
  if (resetName) document.getElementById('import-name').value = plan.name;

  const notes = [`<b>${plural(plan.workouts.length, 'treino')} · ${plural(all.length, 'exercício')}</b>`];
  notes.push(out ? `⚠️ ${out} fora do catálogo: escolha um equivalente ou deixe como personalizado (sem foto).` : '✅ Todos os exercícios estão no catálogo.');
  if (defaulted) notes.push(`⚠️ ${defaulted} sem séries ou reps no arquivo: usei 3 séries e 10-12 reps no que faltava.`);
  if (importData.kind === 'backup') notes.push('Este arquivo é um backup: só os treinos entram. O histórico e as cargas dele não são importados.');
  document.getElementById('import-summary').innerHTML = notes.map((n) => `<p>${n}</p>`).join('');

  const mesoKey = currentWeekInfo(state.settings).mesoKey;
  document.getElementById('import-list').innerHTML = plan.workouts.map((w, i) => `<div class="imp-workout">
      <h3>Treino ${escapeHtml(w.label)}${w.subtitle ? `<span class="ex-meta"> · ${escapeHtml(w.subtitle)}</span>` : ''}</h3>
      ${w.exercises.map((e, j) => `<div class="imp-row">
        <div class="imp-name">${e.cat ? '✅' : '⚠️'} ${escapeHtml(e.cat ? e.cat.name_pt : e.name)}</div>
        ${e.cat && Catalog.norm(e.cat.name_pt) !== Catalog.norm(e.name) ? `<div class="ex-meta">no arquivo: ${escapeHtml(e.name)}</div>` : ''}
        <div class="ex-meta">${e.sets}x ${escapeHtml(e.reps[mesoKey])} · descanso ${escapeHtml(e.rest)}</div>
        ${e.cat && !e.chosen ? '' : `<div class="imp-actions">
          ${e.chosen ? `<button type="button" class="btn-secondary" data-imp-undo="${i}:${j}">Desfazer</button>` : ''}
          ${!e.cat && e.suggestion ? `<button type="button" class="btn-secondary" data-imp-use="${i}:${j}">Usar “${escapeHtml(e.suggestion.name_pt)}”</button>` : ''}
          <button type="button" class="btn-secondary" data-imp-pick="${i}:${j}">Escolher no catálogo</button></div>`}
      </div>`).join('')}
    </div>`).join('');
}

function chooseImportExercise(ref, cat) {
  const [i, j] = ref.split(':').map(Number);
  const plan = importData.plans[importData.index];
  const name = Catalog.norm(plan.workouts[i].exercises[j].name);
  // vale para todas as repetições do mesmo nome no plano
  for (const w of plan.workouts) {
    for (const e of w.exercises) {
      if (Catalog.norm(e.name) !== name) continue;
      e.cat = cat;
      e.chosen = !!cat;
    }
  }
  renderImportPreview();
}

function confirmImport() {
  const plan = importData.plans[importData.index];
  const name = document.getElementById('import-name').value.trim().slice(0, 40);
  if (!name) { document.getElementById('import-name').focus(); showImportError('Dê um nome para a tag.'); return; }
  // trocou por outro exercício: o nome original fica na observação (ex.: "Bi-set")
  const workouts = plan.workouts.map((w) => ({
    ...w,
    exercises: w.exercises.map((e) => (e.chosen ? { ...e, notes: [e.notes, `No arquivo: ${e.name}`].filter(Boolean).join(' · ') } : e)),
  }));
  let tag;
  try { tag = addImportedTag(name, workouts); } catch (e) { showImportError(`Nada foi importado: ${e.message}.`); return; }
  closeImport();
  libOpenTag = tag.id;
  libOpenWorkout = null;
  saveUI({ libOpenTag, libOpenWorkout });
  renderAll();
  showToast(`“${name}” importada com ${plural(workouts.length, 'treino')}.`);
}

async function copyImportInstructions() {
  if (!Catalog.ready) { showImportError('O catálogo ainda não carregou. Abra o app com internet e tente de novo.'); return; }
  const text = TreinoImport.instructions();
  try {
    await navigator.clipboard.writeText(text);
    showToast('Instruções copiadas. Cole na IA junto com o seu treino.');
  } catch (e) {
    downloadFile('instrucoes-treino-ia.txt', text, 'text/plain');
    showToast('Não consegui copiar; baixei as instruções em um arquivo.');
  }
}

function wireImport() {
  const $ = (id) => document.getElementById(id);
  $('import-close').addEventListener('click', closeImport);
  $('import-cancel').addEventListener('click', closeImport);
  $('import-back').addEventListener('click', () => showImportStep('input'));
  $('import-preview-btn').addEventListener('click', () => previewImport($('import-text').value));
  $('import-copy').addEventListener('click', copyImportInstructions);
  $('import-confirm').addEventListener('click', confirmImport);
  $('import-file').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    try { previewImport(await file.text(), file.name); } catch (e) { showImportError('Não consegui ler esse arquivo.'); }
  });
  $('import-plan').addEventListener('change', (ev) => { importData.index = Number(ev.target.value); renderImportPreview(true); });
  $('import-list').addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const ref = b.dataset.impUse || b.dataset.impUndo || b.dataset.impPick;
    const [i, j] = ref.split(':').map(Number);
    const ex = importData.plans[importData.index].workouts[i].exercises[j];
    if (b.dataset.impUse) chooseImportExercise(ref, ex.suggestion);
    else if (b.dataset.impUndo) chooseImportExercise(ref, null);
    else openPicker(null, null, (cat) => chooseImportExercise(ref, cat));
  });
}
