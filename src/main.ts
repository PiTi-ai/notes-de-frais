import './style.css';
import {
  type Expense,
  type Section,
  type Settings,
  addUsage,
  allArchives,
  allExpenses,
  deleteArchive,
  deleteExpense,
  deletePhoto,
  exportBackup,
  expensesOfMonth,
  getArchive,
  getExpense,
  getPhoto,
  getSettings,
  getUsage,
  importBackup,
  putArchive,
  putExpense,
  putPhoto,
  saveSettings,
} from './db';
import { AIError, MODELS, analyzeTicket, parseDictation, testKey, type UsageInfo } from './ai';
import { ROWS, buildPdf, fmt, fmtDate, monthLabel, pageCount } from './pdf';

/* ============================== État ============================== */

type Tab = 'month' | 'add' | 'history' | 'settings';
const $view = document.getElementById('view')!;
const $title = document.getElementById('month-title')!;

const now = new Date();
const pad = (n: number) => String(n).padStart(2, '0');
const todayIso = () => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
let month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
let tab: Tab = 'month';
let settings: Settings;

let draft: Expense | null = null;
let draftPhoto: Blob | null = null; // nouvelle photo pas encore enregistrée
let draftPhotoUrl = '';
let photoRemoved = false;
let busy = '';
let alertMsg: { kind: 'danger' | 'warn' | 'ok'; html: string }[] = [];

const SECTIONS: Record<Section, { short: string; long: string }> = {
  hotel: { short: 'Hôtel / Resto', long: 'Hôtel / Restaurant' },
  transport: { short: 'Autoroute / Parking / SNCF', long: 'Autoroute / Parking / SNCF' },
  divers: { short: 'Divers', long: 'Divers' },
};

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const euro = (n: number) => fmt(n) + ' €';
const monthName = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const t = new Date(y, mo - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const shiftMonth = (m: string, d: number) => {
  const [y, mo] = m.split('-').map(Number);
  const dt = new Date(y, mo - 1 + d, 1);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}`;
};

function toast(msg: string) {
  const t = document.getElementById('toast')!;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout((toast as unknown as { h: number }).h);
  (toast as unknown as { h: number }).h = window.setTimeout(() => t.classList.remove('show'), 2800);
}

function newExpense(section: Section = 'hotel'): Expense {
  const curMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  return {
    id: crypto.randomUUID(),
    month,
    section,
    date: month === curMonth ? todayIso() : `${month}-01`,
    libelle: '',
    categorie: '',
    autrePrecision: '',
    typeEvenement: '',
    codeClient: '',
    fonction: '',
    societe: '',
    montant: 0,
    tva: 0,
    chantier: '',
    etablissement: '',
    provisoire: false,
    createdAt: Date.now(),
  };
}

/* ============================== Rendu ============================== */

async function render() {
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  const showMonthNav = tab === 'month';
  document.querySelectorAll<HTMLElement>('.top .nav').forEach((b) => (b.style.visibility = showMonthNav ? 'visible' : 'hidden'));
  if (tab === 'month') return renderMonth();
  if (tab === 'add') return renderAdd();
  if (tab === 'history') return renderHistory();
  return renderSettings();
}

async function renderMonth() {
  $title.innerHTML = `${esc(monthName(month))}<small>Note de frais</small>`;
  const list = await expensesOfMonth(month);
  const archive = await getArchive(month);
  const usage = await getUsage(month);
  const total = list.reduce((s, e) => s + e.montant, 0);
  const tva = list.reduce((s, e) => s + e.tva, 0);
  const banners: string[] = [];

  if (!settings.collaborateur || !settings.agence || !settings.entete) {
    banners.push(`<div class="banner">👋 Renseignez l'en-tête de la fiche (société), votre agence et votre nom dans <b>Paramètres</b> : ils apparaîtront sur la fiche.</div>`);
  }
  const curMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  if (!archive && month === curMonth && now.getDate() >= lastDay - 2 && list.length) {
    banners.push(`<div class="banner">⏰ Fin de mois : pensez à générer la fiche et à envoyer l'enveloppe au siège.</div>`);
  }
  if (!archive && month < curMonth && list.length) {
    banners.push(`<div class="banner">Ce mois n'a pas encore été clôturé.</div>`);
  }
  if (archive) {
    const modified = list.some((e) => (e.updatedAt ?? e.createdAt) > archive.generatedAt);
    banners.push(
      modified
        ? `<div class="banner">✏️ Des dépenses ont changé depuis l'archivage du ${new Date(archive.generatedAt).toLocaleDateString('fr-FR')}. Pensez à régénérer la fiche.</div>`
        : `<div class="banner ok">✅ Fiche archivée le ${new Date(archive.generatedAt).toLocaleDateString('fr-FR')}.</div>`,
    );
  }
  const prov = list.filter((e) => e.provisoire);
  if (prov.length) {
    banners.push(
      `<div class="banner danger">⚠️ ${prov.length} justificatif(s) marqué(s) « provisoire » ou raturé(s) : ils ne sont pas recevables. Demandez un ticket définitif.</div>`,
    );
  }
  const pages = pageCount(list);
  if (pages > 1) {
    banners.push(`<div class="banner">📄 Trop de lignes pour une seule fiche : <b>${pages} feuilles</b> seront générées.</div>`);
  }

  const section = (s: Section, max: number) => {
    const items = list.filter((e) => e.section === s);
    const sub = items.reduce((a, e) => a + e.montant, 0);
    return `<div class="card"><h2>${SECTIONS[s].long} <small>${items.length}/${max} lignes · ${euro(sub)}</small></h2>
      ${
        items.length
          ? items
              .map(
                (e) => `<div class="item" data-action="edit" data-id="${e.id}">
              <div class="d">${esc(fmtDate(e.date).slice(0, 5))}</div>
              <div class="t"><div>${esc(e.libelle || e.etablissement || '(sans libellé)')}${e.provisoire ? '<span class="badge">provisoire</span>' : ''}</div>
                <small>${esc([e.etablissement && e.libelle ? e.etablissement : '', e.societe, e.chantier ? 'Ch. ' + e.chantier : ''].filter(Boolean).join(' · '))}${e.photoId ? ' 📎' : ''}</small></div>
              <div class="m">${euro(e.montant)}${e.tva ? `<small>TVA ${fmt(e.tva)}</small>` : ''}</div></div>`,
              )
              .join('')
          : `<p class="empty">Aucune dépense.</p>`
      }</div>`;
  };

  $view.innerHTML = `
    ${banners.join('')}
    <div class="card"><div class="totals">
      <div><span>Total du mois</span><b>${euro(total)}</b></div>
      <div><span>TVA à récupérer</span><b>${euro(tva)}</b></div>
    </div>
    <p class="muted" style="margin:10px 0 0">${list.length} dépense(s)${usage.costUsd ? ` · coût IA du mois : ${usage.costUsd.toFixed(3).replace('.', ',')} $` : ''}</p></div>
    <div class="btn-row" style="margin-bottom:14px">
      <button class="btn" data-action="add-new">＋ Ajouter une dépense</button>
    </div>
    ${section('hotel', ROWS.hotel)}
    ${section('transport', ROWS.transport)}
    <div class="card"><h2>Frais routiers <small>à compléter à la main</small></h2><p class="empty">Les lignes restent vierges sur la fiche imprimée.</p></div>
    ${section('divers', ROWS.divers)}
    <div class="btn-row">
      <button class="btn secondary" data-action="preview-pdf" ${list.length ? '' : 'disabled'}>👁️ Aperçu PDF</button>
      <button class="btn" data-action="close-month" ${list.length ? '' : 'disabled'}>📄 ${archive ? 'Régénérer et archiver' : 'Clôturer et archiver'}</button>
    </div>`;
}

async function knownValues() {
  const all = await allExpenses();
  const uniq = (k: keyof Expense) => {
    const count = new Map<string, number>();
    for (const e of all) {
      const v = String(e[k] ?? '').trim();
      if (v) count.set(v, (count.get(v) ?? 0) + 1);
    }
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([v]) => v).slice(0, 60);
  };
  return {
    invites: uniq('libelle'),
    societes: uniq('societe'),
    chantiers: uniq('chantier'),
    codesClient: uniq('codeClient'),
    fonctions: uniq('fonction'),
    evenements: uniq('typeEvenement'),
    autres: uniq('autrePrecision'),
  };
}

async function renderAdd() {
  if (!draft) draft = newExpense();
  const e = draft;
  const isEdit = !!(await getExpense(e.id));
  $title.innerHTML = `${isEdit ? 'Modifier' : 'Nouvelle'} dépense<small>${esc(monthName(e.month))}</small>`;
  const k = await knownValues();
  const dl = (id: string, vals: string[]) => `<datalist id="${id}">${vals.map((v) => `<option value="${esc(v)}">`).join('')}</datalist>`;
  const photoUrl = draftPhotoUrl || (e.photoId && !photoRemoved ? URL.createObjectURL((await getPhoto(e.photoId)) ?? new Blob()) : '');
  const hasKey = !!settings.apiKey;
  const speech = 'webkitSpeechRecognition' in window || 'SpeechRecognition' in window;

  const field = (name: keyof Expense, label: string, attrs = '') => {
    const v = e[name];
    const shown = name === 'montant' || name === 'tva' ? (v ? fmt(Number(v)) : '') : v;
    return `<label class="f">${label}<input name="${name}" value="${esc(shown)}" ${attrs}></label>`;
  };

  $view.innerHTML = `
    ${alertMsg.map((a) => `<div class="banner ${a.kind === 'warn' ? '' : a.kind}">${a.html}</div>`).join('')}
    <div class="card">
      <h2>Justificatif</h2>
      <div class="photo-zone">
        ${photoUrl ? `<img src="${photoUrl}" alt="Ticket" data-action="view-photo">` : ''}
        <div class="btn-row" style="flex:1">
          <button class="btn" data-action="take-photo" ${busy ? 'disabled' : ''}>📷 ${photoUrl ? 'Reprendre' : 'Photographier'}</button>
          <button class="btn secondary" data-action="pick-photo" ${busy ? 'disabled' : ''}>🖼️ Galerie</button>
        </div>
      </div>
      ${photoUrl ? `<div class="btn-row" style="margin-top:8px"><button class="btn small secondary" data-action="reanalyze" ${busy || !hasKey ? 'disabled' : ''}>🔁 Relire le ticket</button><button class="btn small danger" data-action="remove-photo">Retirer la photo</button></div>` : ''}
      <div class="status">${busy ? `<span class="spin"></span> ${esc(busy)}` : hasKey ? 'La photo est lue automatiquement (date, montant, TVA).' : '⚠️ Sans clé API (Paramètres), la photo est seulement conservée : saisissez les montants à la main.'}</div>
      <input type="file" id="cam" accept="image/*" capture="environment" hidden>
      <input type="file" id="gal" accept="image/*" hidden>
    </div>

    <div class="card">
      <h2>Rubrique</h2>
      <div class="seg">${(Object.keys(SECTIONS) as Section[])
        .map((s) => `<button data-action="set-section" data-v="${s}" class="${e.section === s ? 'on' : ''}">${SECTIONS[s].short}</button>`)
        .join('')}</div>
      <form id="form" autocomplete="off">
        <div class="grid2">
          ${field('date', 'Date', 'type="date" required')}
          ${field('chantier', 'N° de chantier', 'list="dl-chantier" inputmode="text"')}
          ${field('montant', 'Montant TTC (€)', 'type="text" inputmode="decimal"')}
          ${field('tva', 'TVA à récupérer (€)', 'type="text" inputmode="decimal"')}
        </div>
        ${field('etablissement', 'Établissement', '')}
        ${
          e.section === 'hotel'
            ? `
          ${field('libelle', 'Nom(s) Prénom(s) invité(s) / commentaire', 'list="dl-invites"')}
          <div class="muted" style="margin-bottom:6px">Catégorie invité</div>
          <div class="seg four">${(['client', 'collab', 'autre', ''] as const)
            .map(
              (c) =>
                `<button type="button" data-action="set-cat" data-v="${c}" class="${e.categorie === c ? 'on' : ''}">${{ client: 'Client', collab: 'Collab', autre: 'Autre', '': 'Aucune' }[c]}</button>`,
            )
            .join('')}</div>
          ${e.categorie === 'autre' ? field('autrePrecision', 'Autre : préciser', 'list="dl-autres"') : ''}
          ${field('typeEvenement', "Type d'évènement", 'list="dl-evt" placeholder="Relation client, point chantier…"')}
          <div class="grid2">
            ${field('codeClient', 'Code client', 'list="dl-code"')}
            ${field('fonction', 'Fonction', 'list="dl-fonction"')}
          </div>
          ${field('societe', 'Société', 'list="dl-societe"')}`
            : field('libelle', 'Libellé / commentaire', 'list="dl-invites"')
        }
        <label class="f" style="display:flex;gap:8px;align-items:center;color:var(--text)">
          <input type="checkbox" name="provisoire" ${e.provisoire ? 'checked' : ''} style="width:auto;margin:0"> Justificatif provisoire ou raturé
        </label>
      </form>
      ${dl('dl-invites', k.invites)}${dl('dl-chantier', k.chantiers)}${dl('dl-code', k.codesClient)}${dl('dl-fonction', k.fonctions)}${dl('dl-societe', k.societes)}${dl('dl-evt', ['Relation client', 'Point chantier', 'Réunion', ...k.evenements.filter((v) => !['Relation client', 'Point chantier', 'Réunion'].includes(v))])}${dl('dl-autres', k.autres)}
    </div>

    <div class="card">
      <h2>Dicter ou écrire les compléments</h2>
      <div class="dict">
        <label class="f">Ex. : « Déjeuner avec Paul Martin, client, conducteur de travaux chez Eiffage, point chantier 2451 »
          <textarea id="dict" placeholder="Dictez ou tapez ici…"></textarea></label>
        ${speech ? `<button class="mic" data-action="mic" aria-label="Dicter">🎤</button>` : ''}
      </div>
      ${speech ? '' : `<p class="hint" style="margin-top:6px">Astuce : utilisez le micro de votre clavier pour dicter dans la zone ci-dessus.</p>`}
      <button class="btn secondary" style="width:100%;margin-top:10px" data-action="apply-dictation" ${hasKey && !busy ? '' : 'disabled'}>✨ Remplir les champs avec ce texte</button>
    </div>

    <div class="btn-row">
      ${isEdit ? `<button class="btn danger" data-action="delete">Supprimer</button>` : `<button class="btn secondary" data-action="cancel">Annuler</button>`}
      <button class="btn" data-action="save" ${busy ? 'disabled' : ''}>Enregistrer</button>
    </div>`;

  document.getElementById('cam')!.addEventListener('change', onPhoto);
  document.getElementById('gal')!.addEventListener('change', onPhoto);
}

function parseNum(v: string): number {
  const n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.').replace(/[^\d.-]/g, ''));
  return isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** Recopie le formulaire dans le brouillon (avant tout re-rendu). */
function syncForm() {
  const f = document.getElementById('form') as HTMLFormElement | null;
  if (!f || !draft) return;
  const fd = new FormData(f);
  for (const [k, v] of fd.entries()) {
    if (k === 'montant' || k === 'tva') (draft as unknown as Record<string, unknown>)[k] = parseNum(String(v));
    else if (k !== 'provisoire') (draft as unknown as Record<string, unknown>)[k] = String(v).trim();
  }
  draft.provisoire = fd.has('provisoire');
}

async function renderHistory() {
  $title.innerHTML = `Historique<small>Fiches archivées</small>`;
  const archives = await allArchives();
  const all = await allExpenses();
  const months = new Set(all.map((e) => e.month));
  const open = [...months].filter((m) => !archives.some((a) => a.month === m)).sort().reverse();
  $view.innerHTML = `
    <div class="card"><h2>Fiches générées</h2>
      ${
        archives.length
          ? archives
              .map(
                (a) => `<div class="item" style="cursor:default">
          <div class="t"><div style="text-transform:capitalize;font-weight:600">${esc(monthName(a.month))}</div>
            <small>${a.count} dépense(s) · générée le ${new Date(a.generatedAt).toLocaleDateString('fr-FR')}</small></div>
          <div class="m">${euro(a.total)}<small>TVA ${fmt(a.tva)}</small></div>
        </div>
        <div class="btn-row" style="margin-bottom:8px">
          <button class="btn small" data-action="share-archive" data-m="${a.month}">📄 PDF</button>
          <button class="btn small secondary" data-action="goto-month" data-m="${a.month}">Voir le détail</button>
          <button class="btn small danger" data-action="del-archive" data-m="${a.month}">Supprimer</button>
        </div>`,
              )
              .join('')
          : '<p class="empty">Aucune fiche archivée pour l’instant.</p>'
      }
    </div>
    ${
      open.length
        ? `<div class="card"><h2>Mois non clôturés</h2>${open
            .map(
              (m) =>
                `<div class="item" data-action="goto-month" data-m="${m}"><div class="t" style="text-transform:capitalize">${esc(monthName(m))}</div><div class="m">›</div></div>`,
            )
            .join('')}</div>`
        : ''
    }
    <div class="card"><h2>Sauvegarde</h2>
      <p class="muted" style="margin-top:0">Les données ne sont stockées que sur ce téléphone. Exportez régulièrement une sauvegarde (Drive, e-mail…) pour ne rien perdre en cas de changement de téléphone.</p>
      <div class="btn-row">
        <button class="btn secondary" data-action="export">⬇️ Exporter</button>
        <button class="btn secondary" data-action="import">⬆️ Restaurer</button>
      </div>
      <input type="file" id="imp" accept="application/json,.json" hidden>
    </div>`;
  document.getElementById('imp')!.addEventListener('change', async (ev) => {
    const f = (ev.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const n = await importBackup(f);
      settings = await getSettings();
      toast(`${n} dépense(s) restaurée(s)`);
      render();
    } catch (err) {
      toast((err as Error).message);
    }
  });
}

async function renderSettings() {
  $title.innerHTML = `Paramètres<small>Informations de la fiche</small>`;
  const s = settings;
  const usage = await getUsage(month);
  $view.innerHTML = `
    <form id="settings" autocomplete="off">
    <div class="card"><h2>Identité</h2>
      <label class="f">Agence<input name="agence" value="${esc(s.agence)}"></label>
      <label class="f">Collaborateur (Nom Prénom)<input name="collaborateur" value="${esc(s.collaborateur)}"></label>
      <label class="f">Code collaborateur<input name="codeCollaborateur" value="${esc(s.codeCollaborateur)}"></label>
      <label class="f">En-tête de la fiche (société, ville)<input name="entete" value="${esc(s.entete)}" placeholder="Ex. : NOM SOCIÉTÉ - CODE POSTAL VILLE"></label>
    </div>
    <div class="card"><h2>Lecture automatique (IA)</h2>
      <label class="f">Clé API Anthropic<input name="apiKey" type="password" value="${esc(s.apiKey)}" placeholder="sk-ant-…" autocapitalize="off" spellcheck="false"></label>
      <p class="hint">Créez-la sur console.anthropic.com → API Keys. Elle reste sur ce téléphone et n'est jamais incluse dans les sauvegardes.</p>
      <label class="f">Modèle<select name="model">${Object.entries(MODELS)
        .map(([id, m]) => `<option value="${id}" ${s.model === id ? 'selected' : ''}>${esc(m.label)}</option>`)
        .join('')}</select></label>
      <p class="muted" style="margin:0 0 10px">Coût IA en ${esc(monthName(month))} : ${usage.costUsd.toFixed(3).replace('.', ',')} $ (${usage.inputTokens + usage.outputTokens} tokens)</p>
      <button type="button" class="btn small secondary" data-action="test-key">Tester la clé</button>
    </div>
    </form>
    <div class="btn-row" style="margin-bottom:14px"><button class="btn" data-action="save-settings">Enregistrer</button></div>
    <div class="card"><h2>Rappel mensuel</h2>
      <p class="muted" style="margin-top:0">Ajoute à votre agenda un rappel récurrent l'avant-dernier jour de chaque mois pour envoyer l'enveloppe.</p>
      <button class="btn secondary" data-action="ics">📅 Ajouter le rappel à l'agenda</button>
    </div>
    <div class="card"><h2>Installer l'application</h2>
      <p class="muted" style="margin:0">iPhone : Safari → bouton Partager → « Sur l'écran d'accueil ».<br>Android : Chrome → menu ⋮ → « Installer l'application ».</p>
    </div>`;
}

/* ============================== Photo & IA ============================== */

async function resizeImage(file: Blob, max = 1600): Promise<Blob> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const r = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * r);
  c.height = Math.round(bmp.height * r);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Image illisible'))), 'image/jpeg', 0.85));
}

async function blobB64(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

async function recordUsage(u: UsageInfo) {
  await addUsage(`${now.getFullYear()}-${pad(now.getMonth() + 1)}`, u.inputTokens, u.outputTokens, u.costUsd);
}

async function onPhoto(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || !draft) return;
  syncForm();
  try {
    draftPhoto = await resizeImage(file);
  } catch {
    toast("Impossible de lire l'image");
    return;
  }
  if (draftPhotoUrl) URL.revokeObjectURL(draftPhotoUrl);
  draftPhotoUrl = URL.createObjectURL(draftPhoto);
  photoRemoved = false;
  await analyze();
}

async function analyze() {
  if (!draft) return;
  const photo = draftPhoto ?? (draft.photoId ? await getPhoto(draft.photoId) : undefined);
  if (!photo || !settings.apiKey) return render();
  busy = 'Lecture du ticket…';
  alertMsg = [];
  await render();
  try {
    const { data, usage } = await analyzeTicket(settings.apiKey, settings.model, await blobB64(photo), todayIso());
    await recordUsage(usage);
    syncForm();
    const d = draft;
    if (/^\d{4}-\d{2}-\d{2}$/.test(data.date)) d.date = data.date;
    if (data.montant_ttc) d.montant = Math.round(data.montant_ttc * 100) / 100;
    d.tva = Math.round((data.tva || 0) * 100) / 100;
    if (data.etablissement) d.etablissement = data.etablissement;
    d.section = data.section;
    if (data.section !== 'hotel' && !d.libelle) d.libelle = data.libelle;
    d.provisoire = data.provisoire;
    if (data.provisoire)
      alertMsg.push({ kind: 'danger', html: '⚠️ Ce justificatif semble <b>provisoire ou raturé</b> : il ne sera pas accepté par le siège. Demandez un ticket définitif.' });
    if (data.remarque) alertMsg.push({ kind: 'warn', html: '🔎 ' + esc(data.remarque) + ' — vérifiez les montants.' });
    const dup = (await allExpenses()).find((x) => x.id !== d.id && x.date === d.date && Math.abs(x.montant - d.montant) < 0.005);
    if (dup) alertMsg.push({ kind: 'warn', html: `🔁 Une dépense identique existe déjà (${esc(fmtDate(dup.date))}, ${esc(euro(dup.montant))}). Doublon ?` });
    alertMsg.push({ kind: 'ok', html: '✅ Ticket lu. Vérifiez puis complétez les informations manquantes.' });
  } catch (err) {
    alertMsg.push({ kind: 'danger', html: esc(err instanceof AIError ? err.message : 'Erreur : ' + (err as Error).message) });
  } finally {
    busy = '';
    render();
  }
}

/* Dictée vocale (Web Speech API) */
type Rec = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null };
let rec: Rec | null = null;

function toggleMic(btn: HTMLElement) {
  if (rec) {
    rec.stop();
    return;
  }
  const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!Ctor) return;
  const ta = document.getElementById('dict') as HTMLTextAreaElement;
  const base = ta.value ? ta.value.trimEnd() + ' ' : '';
  rec = new Ctor() as Rec;
  rec.lang = 'fr-FR';
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = (e: any) => {
    let txt = '';
    for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
    ta.value = base + txt;
  };
  rec.onerror = (e: any) => toast(e.error === 'not-allowed' ? 'Micro non autorisé' : 'Dictée interrompue');
  rec.onend = () => {
    rec = null;
    btn.classList.remove('rec');
  };
  btn.classList.add('rec');
  rec.start();
}

async function applyDictation() {
  const ta = document.getElementById('dict') as HTMLTextAreaElement | null;
  const text = ta?.value.trim();
  if (!text || !draft) return toast('Dictez ou écrivez d’abord quelque chose');
  syncForm();
  busy = 'Analyse du texte…';
  alertMsg = [];
  await render();
  try {
    const k = await knownValues();
    const { data, usage } = await parseDictation(settings.apiKey, settings.model, text, draft.section, {
      societes: k.societes,
      invites: k.invites,
      chantiers: k.chantiers,
      codesClient: k.codesClient,
    });
    await recordUsage(usage);
    const d = draft;
    const set = (key: 'libelle' | 'autrePrecision' | 'typeEvenement' | 'codeClient' | 'fonction' | 'societe' | 'chantier') => {
      if (data[key]) d[key] = data[key];
    };
    (['libelle', 'autrePrecision', 'typeEvenement', 'codeClient', 'fonction', 'societe', 'chantier'] as const).forEach(set);
    if (data.categorie) d.categorie = data.categorie;
    if (/^\d{4}-\d{2}-\d{2}$/.test(data.date)) d.date = data.date;
    if (data.montant) d.montant = data.montant;
    if (data.tva) d.tva = data.tva;
    alertMsg.push({ kind: 'ok', html: '✅ Champs complétés : vérifiez avant d’enregistrer.' });
  } catch (err) {
    alertMsg.push({ kind: 'danger', html: esc(err instanceof AIError ? err.message : 'Erreur : ' + (err as Error).message) });
  } finally {
    busy = '';
    await render();
    const t = document.getElementById('dict') as HTMLTextAreaElement | null;
    if (t) t.value = text;
  }
}

async function saveDraft() {
  if (!draft) return;
  syncForm();
  const d = draft;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return toast('Indiquez la date');
  if (!d.montant) return toast('Indiquez le montant');
  if (d.section !== 'hotel') {
    d.categorie = '';
    d.autrePrecision = '';
  } else if (d.categorie !== 'autre') d.autrePrecision = '';
  if (photoRemoved && d.photoId) {
    await deletePhoto(d.photoId);
    d.photoId = undefined;
  }
  if (draftPhoto) {
    if (d.photoId) await deletePhoto(d.photoId);
    d.photoId = crypto.randomUUID();
    await putPhoto(d.photoId, draftPhoto);
  }
  d.month = d.date.slice(0, 7);
  d.updatedAt = Date.now();
  await putExpense(d);
  const moved = d.month !== month;
  month = d.month;
  resetDraft();
  tab = 'month';
  toast(moved ? `Enregistré dans ${monthName(month)}` : 'Dépense enregistrée');
  render();
}

function resetDraft() {
  draft = null;
  draftPhoto = null;
  if (draftPhotoUrl) URL.revokeObjectURL(draftPhotoUrl);
  draftPhotoUrl = '';
  photoRemoved = false;
  alertMsg = [];
  busy = '';
}

/* ============================== PDF ============================== */

const fileName = (m: string) => `note-de-frais-${m}${settings.collaborateur ? '-' + settings.collaborateur.replace(/[^\w-]+/g, '_') : ''}.pdf`;

async function deliverPdf(blob: Blob, name: string) {
  const file = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function previewPdf() {
  const list = await expensesOfMonth(month);
  const blob = buildPdf(month, list, settings).output('blob');
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank');
  if (!w) await deliverPdf(blob, fileName(month));
}

async function closeMonth() {
  const list = await expensesOfMonth(month);
  const prov = list.filter((e) => e.provisoire).length;
  if (prov && !confirm(`${prov} justificatif(s) provisoire(s) ou raturé(s) seront refusés. Générer quand même ?`)) return;
  const blob = buildPdf(month, list, settings).output('blob');
  await putArchive({
    month,
    generatedAt: Date.now(),
    total: list.reduce((s, e) => s + e.montant, 0),
    tva: list.reduce((s, e) => s + e.tva, 0),
    count: list.length,
    pdf: blob,
  });
  toast('Fiche archivée');
  await render();
  await deliverPdf(blob, fileName(month));
}

/* ============================== Rappel agenda ============================== */

function downloadIcs() {
  const d = new Date();
  const start = `${d.getFullYear()}${pad(d.getMonth() + 1)}01T090000`;
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//notes-de-frais//FR',
    'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@notes-de-frais`,
    `DTSTAMP:${d.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART:${start}`,
    'DURATION:PT15M',
    'RRULE:FREQ=MONTHLY;BYMONTHDAY=-2',
    'SUMMARY:Note de frais : générer la fiche et envoyer l’enveloppe',
    'DESCRIPTION:Ouvrir l’application Notes de frais > Clôturer et archiver\\, imprimer\\, coller sur l’enveloppe.',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:Note de frais à envoyer',
    'TRIGGER:PT0M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'rappel-note-de-frais.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/* ============================== Évènements ============================== */

document.addEventListener('click', async (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-action],[data-tab]');
  if (!el) return;
  if (el.dataset.tab) {
    const t = el.dataset.tab as Tab;
    if (tab === 'add') syncForm();
    if (t === 'add' && tab === 'add') {
      if (confirmLeave()) {
        resetDraft();
      } else return;
    }
    tab = t;
    return render();
  }
  const a = el.dataset.action!;
  if (el.tagName === 'BUTTON') ev.preventDefault();
  switch (a) {
    case 'prev-month':
      month = shiftMonth(month, -1);
      return render();
    case 'next-month':
      month = shiftMonth(month, 1);
      return render();
    case 'add-new':
      resetDraft();
      tab = 'add';
      return render();
    case 'edit': {
      resetDraft();
      draft = (await getExpense(el.dataset.id!)) ?? null;
      tab = 'add';
      return render();
    }
    case 'take-photo':
      return document.getElementById('cam')!.click();
    case 'pick-photo':
      return document.getElementById('gal')!.click();
    case 'reanalyze':
      syncForm();
      return analyze();
    case 'remove-photo':
      syncForm();
      draftPhoto = null;
      if (draftPhotoUrl) URL.revokeObjectURL(draftPhotoUrl);
      draftPhotoUrl = '';
      photoRemoved = true;
      return render();
    case 'view-photo': {
      const v = document.createElement('div');
      v.className = 'viewer';
      v.innerHTML = `<img src="${(el as HTMLImageElement).src}" alt="">`;
      v.onclick = () => v.remove();
      document.body.appendChild(v);
      return;
    }
    case 'set-section':
      syncForm();
      draft!.section = el.dataset.v as Section;
      return render();
    case 'set-cat':
      syncForm();
      draft!.categorie = el.dataset.v as Expense['categorie'];
      return render();
    case 'mic':
      return toggleMic(el);
    case 'apply-dictation':
      return applyDictation();
    case 'save':
      return saveDraft();
    case 'cancel':
      resetDraft();
      tab = 'month';
      return render();
    case 'delete':
      if (!confirm('Supprimer cette dépense et sa photo ?')) return;
      await deleteExpense(draft!.id);
      resetDraft();
      tab = 'month';
      toast('Dépense supprimée');
      return render();
    case 'preview-pdf':
      return previewPdf();
    case 'close-month':
      return closeMonth();
    case 'share-archive': {
      const arc = await getArchive(el.dataset.m!);
      if (arc) await deliverPdf(arc.pdf, fileName(arc.month));
      return;
    }
    case 'goto-month':
      month = el.dataset.m!;
      tab = 'month';
      return render();
    case 'del-archive':
      if (!confirm('Supprimer cette fiche archivée ? (les dépenses sont conservées)')) return;
      await deleteArchive(el.dataset.m!);
      return render();
    case 'export': {
      const blob = await exportBackup();
      const name = `sauvegarde-notes-de-frais-${todayIso()}.json`;
      const file = new File([blob], name, { type: 'application/json' });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: name });
          return;
        } catch (err) {
          if ((err as Error).name === 'AbortError') return;
        }
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return;
    }
    case 'import':
      return document.getElementById('imp')!.click();
    case 'save-settings':
    case 'test-key': {
      const f = document.getElementById('settings') as HTMLFormElement;
      const fd = new FormData(f);
      settings = {
        ...settings,
        agence: String(fd.get('agence') ?? '').trim(),
        collaborateur: String(fd.get('collaborateur') ?? '').trim(),
        codeCollaborateur: String(fd.get('codeCollaborateur') ?? '').trim(),
        entete: String(fd.get('entete') ?? '').trim(),
        apiKey: String(fd.get('apiKey') ?? '').trim(),
        model: String(fd.get('model') ?? settings.model),
      };
      await saveSettings(settings);
      if (a === 'save-settings') return toast('Paramètres enregistrés');
      el.setAttribute('disabled', '');
      try {
        await testKey(settings.apiKey, settings.model);
        toast('✅ Clé API valide');
      } catch (err) {
        toast((err as Error).message);
      } finally {
        el.removeAttribute('disabled');
      }
      return;
    }
    case 'ics':
      return downloadIcs();
  }
});

function confirmLeave() {
  return !draft || confirm('Abandonner la saisie en cours ?');
}

/* ============================== Démarrage ============================== */

(async () => {
  settings = await getSettings();
  // Demande au navigateur de ne pas effacer les données (important sur iPhone).
  navigator.storage?.persist?.().catch(() => {});
  render();
})();
