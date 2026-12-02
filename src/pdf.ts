import { jsPDF } from 'jspdf';
import type { Expense, Settings } from './db';

export const ROWS = { hotel: 11, transport: 4, routiers: 3, divers: 4 } as const;

/** Format « 1 234,50 » avec des espaces simples (compatibles avec les polices PDF standard). */
export function fmt(n: number): string {
  const [i, d] = Math.abs(n).toFixed(2).split('.');
  return (n < 0 ? '-' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + d;
}
export function fmtDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1].slice(2)}` : iso;
}
export function monthLabel(month: string): string {
  const [y, m] = month.split('-');
  return `${m}/${y}`;
}

const sum = (l: Expense[], k: 'montant' | 'tva') => l.reduce((s, e) => s + (e[k] || 0), 0);

function chunk<T>(l: T[], n: number, page: number): T[] {
  return l.slice(page * n, page * n + n);
}

export function pageCount(expenses: Expense[]): number {
  const c = (s: string, n: number) => Math.ceil(expenses.filter((e) => e.section === s).length / n);
  return Math.max(1, c('hotel', ROWS.hotel), c('transport', ROWS.transport), c('divers', ROWS.divers));
}

export function buildPdf(month: string, expenses: Expense[], s: Settings): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const hotel = expenses.filter((e) => e.section === 'hotel');
  const transport = expenses.filter((e) => e.section === 'transport');
  const divers = expenses.filter((e) => e.section === 'divers');
  const pages = pageCount(expenses);
  for (let p = 0; p < pages; p++) {
    if (p > 0) doc.addPage();
    drawPage(doc, month, s, chunk(hotel, ROWS.hotel, p), chunk(transport, ROWS.transport, p), chunk(divers, ROWS.divers, p), p, pages, expenses);
  }
  return doc;
}

function drawPage(
  doc: jsPDF,
  month: string,
  s: Settings,
  hotel: Expense[],
  transport: Expense[],
  divers: Expense[],
  page: number,
  pages: number,
  all: Expense[],
) {
  const X0 = 8;
  const W = 281;
  // Colonnes, proportionnelles à la fiche papier.
  const raw = [143, 110, 230, 73, 72, 156, 170, 98, 97, 177, 124, 84, 109];
  const k = W / raw.reduce((a, b) => a + b, 0);
  const xs: number[] = [X0];
  raw.forEach((w) => xs.push(xs[xs.length - 1] + w * k));
  const [xLab, xDate, xNom, xCli, xCol, xAut, xEvt, xCode, xFon, xSoc, xMont, xChan, xTva, xEnd] = xs;
  const xPrixA = xCode;
  const xPrixB = xCode + (xMont - xCode) * 0.62;

  doc.setDrawColor(0);
  doc.setTextColor(0);
  doc.setLineWidth(0.35);

  /* ---------- En-tête ---------- */
  let y = 8;
  const headerH = 27;
  doc.rect(X0, y, W, headerH);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  const ent = (s.entete || '').toUpperCase();
  const entTxt = ent ? ent + ' -' : '';
  doc.text(entTxt, X0 + 3, y + 7);
  const entW = ent ? doc.getTextWidth(entTxt) + 2.5 : 0;
  doc.setFont('helvetica', 'normal');
  doc.text('ÉCRIRE LISIBLEMENT', X0 + 3 + entW, y + 7);

  doc.setFontSize(10);
  const label = (txt: string, val: string, x: number, yy: number) => {
    doc.setFont('helvetica', 'bold');
    doc.text(txt, x, yy);
    doc.setFont('helvetica', 'normal');
    const w = doc.getTextWidth(txt);
    doc.setFont('helvetica', 'normal');
    doc.text(val, x + w + 2.5, yy);
  };
  label('Note de frais du (mois/année) :', monthLabel(month), X0 + 3, y + 14);
  label('Agence :', s.agence, X0 + 112, y + 14);
  label('Collaborateur :', s.collaborateur, X0 + 205, y + 14);
  label('Code collaborateur :', s.codeCollaborateur, X0 + 205, y + 20);
  doc.setFontSize(7.5);
  doc.text(
    'Concernant les frais de restauration, se référer aux règles de procédures et de compliance (dont seuils autorisés).',
    X0 + 3,
    y + 20,
  );
  doc.text('Les justificatifs « Provisoire » ou avec modification (rature...) ne sont pas recevables.', X0 + 3, y + 23.5);
  if (pages > 1) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(`Feuille ${page + 1}/${pages}`, X0 + W - 3, y + 7, { align: 'right' });
  }
  y += headerH;

  /* ---------- Tableau ---------- */
  const R = 4.75; // hauteur de ligne
  const tableTop = y;
  const hdrH = 11;

  const cell = (txt: string, x1: number, x2: number, yy: number, opts: { align?: 'left' | 'center' | 'right'; bold?: boolean; size?: number } = {}) => {
    if (!txt) return;
    doc.setFont('helvetica', opts.bold ? 'bold' : 'normal');
    doc.setFontSize(opts.size ?? 7);
    const maxW = x2 - x1 - 1.6;
    let t = txt;
    let size = opts.size ?? 7;
    while (size > 5.5 && doc.getTextWidth(t) > maxW) {
      size -= 0.5;
      doc.setFontSize(size);
    }
    if (doc.getTextWidth(t) > maxW) {
      while (t.length > 1 && doc.getTextWidth(t + '…') > maxW) t = t.slice(0, -1);
      t += '…';
    }
    const ty = yy + R / 2 + 1.1;
    if (opts.align === 'right') doc.text(t, x2 - 0.8, ty, { align: 'right' });
    else if (opts.align === 'center') doc.text(t, (x1 + x2) / 2, ty, { align: 'center' });
    else doc.text(t, x1 + 0.8, ty);
  };
  const hline = (x1: number, x2: number, yy: number, w = 0.2) => {
    doc.setLineWidth(w);
    doc.line(x1, yy, x2, yy);
  };
  const vline = (x: number, y1: number, y2: number, w = 0.2) => {
    doc.setLineWidth(w);
    doc.line(x, y1, x, y2);
  };
  const centerLines = (lines: string[], x1: number, x2: number, y1: number, y2: number, size: number, boldFirst = 0) => {
    const lh = size * 0.42;
    let ty = (y1 + y2) / 2 - ((lines.length - 1) * lh) / 2 + size * 0.13;
    lines.forEach((l, i) => {
      doc.setFont('helvetica', i < boldFirst ? 'bold' : 'normal');
      doc.setFontSize(i < boldFirst ? size : size - 1);
      doc.text(l, (x1 + x2) / 2, ty, { align: 'center' });
      ty += lh;
    });
  };

  // Ligne d'en-têtes de colonnes
  doc.setFontSize(7);
  const hMid = tableTop + hdrH / 2;
  centerLines(['Date'], xDate, xNom, tableTop, tableTop + hdrH, 7.5);
  centerLines(['Nom(s) Prénom(s)', 'Invité(s) / commentaire(s)'], xNom, xCli, tableTop, tableTop + hdrH, 7.5);
  centerLines(['Catégorie invité (mettre X)'], xCli, xEvt, tableTop, hMid, 7.5);
  centerLines(['Client'], xCli, xCol, hMid, tableTop + hdrH, 7.5);
  centerLines(['Collab'], xCol, xAut, hMid, tableTop + hdrH, 7.5);
  centerLines(['Autre (à préciser)'], xAut, xEvt, hMid, tableTop + hdrH, 7.5);
  centerLines(["Type d'évènement", '(relation client/', 'point chantiers..)'], xEvt, xCode, tableTop, tableTop + hdrH, 7);
  centerLines(['Info.Invité(s)'], xCode, xMont, tableTop, hMid, 7.5);
  centerLines(['Code Client'], xCode, xFon, hMid, tableTop + hdrH, 7.5);
  centerLines(['Fonction'], xFon, xSoc, hMid, tableTop + hdrH, 7.5);
  centerLines(['Société'], xSoc, xMont, hMid, tableTop + hdrH, 7.5);
  centerLines(['Montant'], xMont, xChan, tableTop, tableTop + hdrH, 7.5);
  centerLines(['N° de', 'chantier'], xChan, xTva, tableTop, tableTop + hdrH, 7.5);
  centerLines(['TVA', 'à récupérer'], xTva, xEnd, tableTop, tableTop + hdrH, 7.5);
  hline(xCli, xEvt, hMid);
  hline(xCode, xMont, hMid);
  ;[xDate, xNom, xCli, xEvt, xCode, xMont, xChan, xTva].forEach((x) => vline(x, tableTop, tableTop + hdrH));
  ;[xCol, xAut, xFon, xSoc].forEach((x) => vline(x, hMid, tableTop + hdrH));
  y = tableTop + hdrH;
  hline(X0, xEnd, y, 0.35);

  const sectionLabel = (lines: string[], y1: number, y2: number, bold: number) => centerLines(lines, xLab, xDate, y1, y2, 8.5, bold);

  const totalRow = (yy: number, montant: number | null, tva: number | null, extra?: () => void) => {
    cell('TOTAL', xDate, xNom, yy, { align: 'center', size: 7.5 });
    if (montant !== null) cell(fmt(montant), xMont, xChan, yy, { align: 'right', bold: true });
    if (tva !== null) cell(fmt(tva), xTva, xEnd, yy, { align: 'right', bold: true });
    extra?.();
  };

  /* Hôtel / restaurant */
  const hTop = y;
  for (let i = 0; i < ROWS.hotel; i++) {
    const e = hotel[i];
    if (e) {
      cell(fmtDate(e.date), xDate, xNom, y, { align: 'center' });
      cell(e.libelle, xNom, xCli, y);
      if (e.categorie === 'client') cell('X', xCli, xCol, y, { align: 'center', bold: true });
      if (e.categorie === 'collab') cell('X', xCol, xAut, y, { align: 'center', bold: true });
      if (e.categorie === 'autre') cell('X ' + e.autrePrecision, xAut, xEvt, y, { bold: false });
      cell(e.typeEvenement, xEvt, xCode, y);
      cell(e.codeClient, xCode, xFon, y);
      cell(e.fonction, xFon, xSoc, y);
      cell(e.societe, xSoc, xMont, y);
      cell(fmt(e.montant), xMont, xChan, y, { align: 'right' });
      cell(e.chantier, xChan, xTva, y, { align: 'center' });
      if (e.tva) cell(fmt(e.tva), xTva, xEnd, y, { align: 'right' });
    }
    y += R;
    hline(xDate, xEnd, y);
  }
  totalRow(y, sum(hotel, 'montant'), sum(hotel, 'tva'));
  y += R;
  ;[xNom, xCli, xCol, xAut, xEvt, xCode, xFon, xSoc, xMont, xChan, xTva].forEach((x) => vline(x, hTop, y));
  vline(xDate, hTop, y);
  sectionLabel(['HÔTEL', 'RESTAURANT', '(compte', '6257007)'], hTop, y, 2);
  hline(X0, xEnd, y, 0.35);

  /* Lignes simples : date | libellé | montant | chantier | tva */
  const simpleSection = (list: Expense[], n: number, labels: string[], bold: number) => {
    const top = y;
    for (let i = 0; i < n; i++) {
      const e = list[i];
      if (e) {
        cell(fmtDate(e.date), xDate, xNom, y, { align: 'center' });
        cell(e.libelle + (e.etablissement && !e.libelle.includes(e.etablissement) ? ' — ' + e.etablissement : ''), xNom, xMont, y);
        cell(fmt(e.montant), xMont, xChan, y, { align: 'right' });
        cell(e.chantier, xChan, xTva, y, { align: 'center' });
        if (e.tva) cell(fmt(e.tva), xTva, xEnd, y, { align: 'right' });
      }
      y += R;
      hline(xDate, xEnd, y);
    }
    totalRow(y, sum(list, 'montant'), sum(list, 'tva'));
    y += R;
    ;[xDate, xNom, xMont, xChan, xTva].forEach((x) => vline(x, top, y));
    sectionLabel(labels, top, y, bold);
    hline(X0, xEnd, y, 0.35);
  };

  simpleSection(transport, ROWS.transport, ['AUTOROUTE', 'PARKING', 'SNCF', '(compte', '6251007)'], 3);

  /* Frais routiers : laissés vierges, à compléter à la main */
  {
    const top = y;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.text('Prix Km (A)', (xPrixA + xPrixB) / 2, top + 2.6, { align: 'center' });
    doc.text('Prix Km (B)', (xPrixB + xMont) / 2, top + 2.6, { align: 'center' });
    for (let i = 0; i < ROWS.routiers; i++) {
      y += R;
      hline(xDate, xEnd, y);
    }
    cell('TOTAL', xDate, xNom, y, { align: 'center', size: 7.5 });
    cell('(C) = (A) X (B)', xNom, xPrixA, y, { size: 7.5 });
    cell('(C)', xMont, xChan, y, { size: 7 });
    y += R;
    ;[xDate, xNom, xPrixA, xPrixB, xMont, xChan, xTva].forEach((x) => vline(x, top, y));
    sectionLabel(['FRAIS', 'ROUTIERS', '(compte', '6251007)'], top, y, 2);
    hline(X0, xEnd, y, 0.35);
  }

  simpleSection(divers, ROWS.divers, ['DIVERS', '(compte suivant', 'la nature de', 'la dépense)'], 1);

  // Cadre extérieur du tableau + colonne de libellés
  doc.setLineWidth(0.35);
  doc.rect(X0, tableTop, W, y - tableTop);
  vline(xDate, tableTop, y, 0.35);

  /* Total général */
  const pageList = [...hotel, ...transport, ...divers];
  const tgH = 9;
  doc.rect(X0, y, W, tgH);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('TOTAL GÉNÉRAL', X0 + 8, y + tgH / 2 + 1.4);
  doc.setLineWidth(0.3);
  doc.rect(xMont, y + 1.3, xChan - xMont - 2, tgH - 2.6);
  doc.rect(xTva, y + 1.3, xEnd - xTva - 1, tgH - 2.6);
  doc.setFontSize(9);
  doc.text(fmt(sum(pageList, 'montant')), xChan - 3, y + tgH / 2 + 1.3, { align: 'right' });
  doc.text(fmt(sum(pageList, 'tva')), xEnd - 2, y + tgH / 2 + 1.3, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.text('(hors frais routiers, à ajouter à la main)', X0 + 45, y + tgH / 2 + 1.2);
  if (pages > 1 && page === pages - 1) {
    doc.setFont('helvetica', 'bold');
    doc.text(
      `Cumul des ${pages} feuilles : ${fmt(sum(all, 'montant'))}  —  TVA : ${fmt(sum(all, 'tva'))}`,
      xMont - 4,
      y + tgH / 2 + 1.2,
      { align: 'right' },
    );
  }
  y += tgH;

  /* Signatures */
  const sigH = 210 - 8 - y;
  doc.setLineWidth(0.35);
  doc.rect(X0, y, W, sigH);
  const s1 = X0 + W * 0.295;
  const s2 = X0 + W * 0.665;
  vline(s1, y, y + sigH, 0.35);
  vline(s2, y, y + sigH, 0.35);
  const sig = (t: string, x1: number, x2: number) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text(t, (x1 + x2) / 2, y + 3.5, { align: 'center' });
    doc.setFontSize(5.5);
    doc.text('Nom/prénom/signature', (x1 + x2) / 2, y + 6, { align: 'center' });
  };
  sig('Le Collaborateur (certifié exact et sincère)', X0, s1);
  sig("Le Responsable d'Agence ou de Service", s1, s2);
  sig('Le Directeur Général Délégué ou le Directeur Opérationnel', s2, X0 + W);
  if (s.collaborateur) {
    doc.setFontSize(8);
    doc.text(s.collaborateur, (X0 + s1) / 2, y + 10.5, { align: 'center' });
  }
}
