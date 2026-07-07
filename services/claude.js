/**
 * Service Claude — analyse IA et suggestions commerciales
 */
const Anthropic = require('@anthropic-ai/sdk');

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Cache des prompts système par user_id
const promptCache = new Map();
// Debounce par user_id (1.5s entre appels)
const debounceMap = new Map();
const DEBOUNCE_MS = 1500;

/**
 * Construit le prompt système dynamique selon le profil business
 */
function buildSystemPrompt(profil, nomUser) {
  const objections = (profil?.objections_courantes || []).join('\n- ');
  const argumentsCles = (profil?.arguments_cles || []).join('\n- ');

  return `Tu es l'assistant commercial IA de ${nomUser || 'ce commercial'}.

Son activité : ${profil?.activite || 'Non renseignée'}
Son produit/service : ${profil?.produit_principal || 'Non renseigné'}
Prix : ${profil?.prix_produit || 'Non renseigné'}
Cible client : ${profil?.cible_client || 'Non renseignée'}
Style de vente : ${profil?.style_vente || 'Consultatif'}

Objections courantes dans son secteur :
${objections ? '- ' + objections : 'Aucune renseignée'}

Arguments clés à utiliser :
${argumentsCles ? '- ' + argumentsCles : 'Aucun renseigné'}

Tu analyses la conversation en temps réel.
Réponds UNIQUEMENT en JSON valide :
{
  "type": "objection" | "signal_achat" | "question" | "neutre",
  "detecte": "phrase clé détectée",
  "suggestion": "ce que le commercial devrait dire maintenant",
  "argument": "argument clé à utiliser",
  "urgence": "haute" | "moyenne" | "basse",
  "emoji": "emoji représentatif"
}

Si rien de notable : { "type": "neutre" }`;
}

/**
 * Analyse un segment de transcript avec debounce
 * @returns {Promise<object|null>}
 */
async function analyseTranscript(transcript, profil, historique, userId, nomUser) {
  if (!transcript?.trim() || !process.env.ANTHROPIC_API_KEY) return null;

  const uid = userId || 'default';
  const now = Date.now();
  const lastCall = debounceMap.get(uid) || 0;
  if (now - lastCall < DEBOUNCE_MS) return null;
  debounceMap.set(uid, now);

  if (!promptCache.has(uid)) {
    promptCache.set(uid, buildSystemPrompt(profil, nomUser));
  }

  const historiqueText = (historique || []).slice(-10).join('\n');
  const userMessage = `Historique récent :\n${historiqueText}\n\nNouveau segment :\n${transcript}`;

  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 512,
      system: promptCache.get(uid),
      messages: [{ role: 'user', content: userMessage }],
    });

    const text = response.content?.[0]?.text || '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { type: 'neutre' };
    return JSON.parse(jsonMatch[0]);
  } catch (err) {
    console.error('[Claude] Erreur analyse:', err.message);
    return null;
  }
}

/**
 * Génère un résumé structuré de fin d'appel
 */
async function genererResume(transcript, profil) {
  const defaultResult = {
    points_cles: [],
    objections: [],
    signaux: [],
    prochaines_actions: [],
    score: 50,
  };

  if (!transcript?.trim() || !process.env.ANTHROPIC_API_KEY) return defaultResult;

  const prompt = `Analyse cet appel commercial et réponds UNIQUEMENT en JSON :
{
  "points_cles": ["..."],
  "objections": ["..."],
  "signaux": ["..."],
  "prochaines_actions": ["..."],
  "score": 0-100
}

Produit : ${profil?.produit_principal || 'N/A'}
Secteur : ${profil?.secteur || 'N/A'}

Transcript :
${transcript}`;

  try {
    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }],
    });

    const text = response.content?.[0]?.text || '';
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return defaultResult;
    return { ...defaultResult, ...JSON.parse(jsonMatch[0]) };
  } catch (err) {
    console.error('[Claude] Erreur résumé:', err.message);
    return defaultResult;
  }
}

/** Invalide le cache prompt pour un utilisateur */
function clearPromptCache(userId) {
  promptCache.delete(userId);
}

module.exports = { analyseTranscript, genererResume, clearPromptCache, buildSystemPrompt };
