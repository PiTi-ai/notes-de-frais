import Anthropic from '@anthropic-ai/sdk';
import type { Section } from './db';

/** Tarifs en $ par million de tokens (entrée, sortie). */
export const MODELS: Record<string, { label: string; input: number; output: number }> = {
  'claude-opus-5-5': { label: 'Claude Opus 5.5 (le plus précis)', input: 4, output: 20 },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5 (intermédiaire)', input: 2, output: 10 },
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5 (le moins cher)', input: 0.1, output: 0.5 },
};

export interface UsageInfo {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface TicketData {
  date: string;
  montant_ttc: number;
  tva: number;
  etablissement: string;
  section: Section;
  libelle: string;
  provisoire: boolean;
  remarque: string;
}

export interface DictationData {
  libelle: string;
  categorie: '' | 'client' | 'collab' | 'autre';
  autrePrecision: string;
  typeEvenement: string;
  codeClient: string;
  fonction: string;
  societe: string;
  chantier: string;
  date: string;
  montant: number;
  tva: number;
}

export class AIError extends Error {}

function client(apiKey: string) {
  if (!apiKey) throw new AIError('Aucune clé API : renseignez-la dans Paramètres.');
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

const TICKET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['date', 'montant_ttc', 'tva', 'etablissement', 'section', 'libelle', 'provisoire', 'remarque'],
  properties: {
    date: { type: 'string', description: 'Date du ticket au format AAAA-MM-JJ, chaîne vide si illisible' },
    montant_ttc: { type: 'number', description: 'Montant total TTC payé en euros, 0 si illisible' },
    tva: { type: 'number', description: 'Montant total de TVA en euros (somme des taux), 0 si absent' },
    etablissement: { type: 'string', description: "Nom de l'établissement ou de l'émetteur" },
    section: {
      type: 'string',
      enum: ['hotel', 'transport', 'divers'],
      description:
        'hotel = hôtel, restaurant, repas, café ; transport = péage autoroute, parking, SNCF/train, transports ; divers = tout le reste (carburant, fournitures, etc.)',
    },
    libelle: { type: 'string', description: 'Libellé court pour la note de frais, ex. « Péage A10 Poitiers » ou « Repas Le Bistrot »' },
    provisoire: {
      type: 'boolean',
      description:
        'true si le justificatif porte la mention « provisoire », « note provisoire », « pré-note », « ticket non valable comme facture », ou comporte une rature ou modification manuscrite',
    },
    remarque: { type: 'string', description: 'Problème éventuel (illisible, montant incertain…), sinon chaîne vide' },
  },
} as const;

const DICTATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['libelle', 'categorie', 'autrePrecision', 'typeEvenement', 'codeClient', 'fonction', 'societe', 'chantier', 'date', 'montant', 'tva'],
  properties: {
    libelle: { type: 'string', description: 'Nom(s) et prénom(s) des invités, ou commentaire / libellé de la dépense' },
    categorie: { type: 'string', enum: ['', 'client', 'collab', 'autre'], description: "Catégorie d'invité" },
    autrePrecision: { type: 'string', description: 'Précision si catégorie = autre (ex. fournisseur, architecte)' },
    typeEvenement: { type: 'string', description: "Type d'évènement : relation client, point chantier, réunion…" },
    codeClient: { type: 'string' },
    fonction: { type: 'string', description: "Fonction de l'invité (ex. conducteur de travaux)" },
    societe: { type: 'string', description: "Société de l'invité" },
    chantier: { type: 'string', description: 'Numéro de chantier' },
    date: { type: 'string', description: 'Date AAAA-MM-JJ si mentionnée' },
    montant: { type: 'number', description: 'Montant TTC si mentionné, sinon 0' },
    tva: { type: 'number', description: 'Montant de TVA si mentionné, sinon 0' },
  },
} as const;

async function callJSON<T>(
  apiKey: string,
  model: string,
  system: string,
  content: Anthropic.Beta.BetaContentBlockParam[],
  schema: Record<string, unknown>,
): Promise<{ data: T; usage: UsageInfo }> {
  const c = client(apiKey);
  // Repli automatique côté serveur si le modèle refuse (disponible sur Opus / Sonnet, pas sur Haiku).
  const withFallback = model !== 'claude-haiku-5-5';
  let res: Anthropic.Beta.BetaMessage;
  try {
    res = await c.beta.messages.create({
      model,
      max_tokens: 8000,
      ...(withFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      system,
      messages: [{ role: 'user', content }],
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new AIError('Clé API refusée : vérifiez-la dans Paramètres.');
    if (err instanceof Anthropic.PermissionDeniedError) throw new AIError("Accès refusé par l'API (crédit épuisé ou modèle non autorisé).");
    if (err instanceof Anthropic.RateLimitError) throw new AIError('Trop de requêtes, réessayez dans une minute.');
    if (err instanceof Anthropic.BadRequestError) throw new AIError('Requête refusée : ' + err.message);
    if (err instanceof Anthropic.APIConnectionError) throw new AIError('Pas de connexion internet : la saisie manuelle reste possible.');
    if (err instanceof Anthropic.APIError) throw new AIError('Erreur du service IA (' + err.status + '), réessayez.');
    throw err;
  }
  if (res.stop_reason === 'refusal') throw new AIError("L'IA n'a pas pu traiter cette image. Saisissez le ticket à la main.");
  if (res.stop_reason === 'max_tokens') throw new AIError('Réponse incomplète, réessayez.');
  const text = res.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')?.text ?? '';
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    throw new AIError("Réponse de l'IA illisible, réessayez.");
  }
  const price = MODELS[res.model] ?? MODELS[model] ?? MODELS['claude-opus-5-5'];
  const inputTokens =
    res.usage.input_tokens + (res.usage.cache_creation_input_tokens ?? 0) + (res.usage.cache_read_input_tokens ?? 0);
  const outputTokens = res.usage.output_tokens;
  const costUsd = (inputTokens * price.input + outputTokens * price.output) / 1e6;
  return { data, usage: { inputTokens, outputTokens, costUsd } };
}

export async function analyzeTicket(apiKey: string, model: string, jpegBase64: string, today: string) {
  return callJSON<TicketData>(
    apiKey,
    model,
    "Tu lis des justificatifs de dépense (tickets de caisse, notes de restaurant, factures d'hôtel, tickets de péage, parking, billets SNCF) " +
      'pour remplir une note de frais française. Lis précisément la date, le total TTC payé et la TVA. ' +
      'Si plusieurs taux de TVA figurent, additionne-les. Les montants utilisent la virgule décimale française. ' +
      `Nous sommes le ${today} : en cas d'année absente ou ambiguë, choisis l'année la plus plausible.`,
    [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpegBase64 } },
      { type: 'text', text: 'Extrais les informations de ce justificatif.' },
    ],
    TICKET_SCHEMA,
  );
}

export async function parseDictation(
  apiKey: string,
  model: string,
  text: string,
  section: Section,
  known: { societes: string[]; invites: string[]; chantiers: string[]; codesClient: string[] },
) {
  const sectionLabel = { hotel: 'hôtel / restaurant', transport: 'autoroute / parking / SNCF', divers: 'divers' }[section];
  return callJSON<DictationData>(
    apiKey,
    model,
    'Tu transformes une note dictée en champs de note de frais. Ne remplis que ce qui est dit ; laisse vide (ou 0) le reste. ' +
      "N'invente rien. Écris les noms de personnes « Prénom NOM ». Corrige les erreurs évidentes de reconnaissance vocale " +
      'en t’appuyant sur les valeurs déjà connues ci-dessous quand elles correspondent.\n' +
      `Valeurs connues — sociétés : ${known.societes.join(', ') || 'aucune'} ; invités : ${known.invites.join(', ') || 'aucun'} ; ` +
      `chantiers : ${known.chantiers.join(', ') || 'aucun'} ; codes client : ${known.codesClient.join(', ') || 'aucun'}.`,
    [{ type: 'text', text: `Rubrique : ${sectionLabel}.\nNote dictée : « ${text} »` }],
    DICTATION_SCHEMA,
  );
}

export async function testKey(apiKey: string, model: string) {
  const c = client(apiKey);
  try {
    await c.messages.create({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Réponds OK.' }] });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new AIError('Clé API refusée.');
    if (err instanceof Anthropic.APIError) throw new AIError('Erreur ' + err.status + ' : ' + err.message);
    throw new AIError('Connexion impossible.');
  }
}
