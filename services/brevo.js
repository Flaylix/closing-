/**
 * Service Brevo — emails transactionnels Closing+
 */
const brevo = require('@getbrevo/brevo');

const SENDER = { name: 'Closing+', email: 'contact@closingplus.fr' };
const APP_URL = process.env.APP_URL || 'http://localhost:6985';

function getApiInstance() {
  const api = new brevo.TransactionalEmailsApi();
  api.setApiKey(brevo.TransactionalEmailsApiApiKeys.apiKey, process.env.BREVO_API_KEY || '');
  return api;
}

/** Template HTML sobre noir et blanc */
function baseTemplate(title, body) {
  return `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="UTF-8"><style>
  body{font-family:Inter,Arial,sans-serif;background:#f5f5f3;margin:0;padding:40px 20px}
  .wrap{max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:40px;border:1px solid rgba(0,0,0,.08)}
  h1{font-family:Syne,sans-serif;font-size:22px;color:#0a0a0a;margin:0 0 24px}
  p{color:#777;font-size:15px;line-height:1.7;margin:0 0 16px}
  .btn{display:inline-block;background:#0a0a0a;color:#fff!important;text-decoration:none;padding:14px 28px;border-radius:10px;font-weight:500;margin-top:8px}
  .footer{margin-top:32px;font-size:12px;color:#aaa}
</style></head>
<body><div class="wrap">
  <h1>${title}</h1>
  ${body}
  <p class="footer">Closing+ — L'IA qui vous souffle les bons mots en direct</p>
</div></body></html>`;
}

async function sendEmail(to, subject, html) {
  if (!process.env.BREVO_API_KEY) {
    console.log('[Brevo] Clé API absente — email simulé:', subject, '→', to);
    return;
  }
  try {
    const api = getApiInstance();
    await api.sendTransacEmail({
      sender: SENDER,
      to: [{ email: to }],
      subject,
      htmlContent: html,
    });
  } catch (err) {
    console.error('[Brevo] Erreur envoi:', err.message);
  }
}

/** Email de bienvenue après inscription */
async function sendWelcomeEmail(user) {
  const html = baseTemplate(
    'Bienvenue sur Closing+ 🎉',
    `<p>Bonjour ${user.nom || ''},</p>
     <p>Votre essai gratuit de <strong>14 jours</strong> est activé. Closing+ va analyser vos appels en temps réel et vous souffler les bons mots au bon moment.</p>
     <p>Commencez par configurer votre profil business pour personnaliser l'IA.</p>
     <a href="${APP_URL}/onboarding.html" class="btn">Configurer mon IA →</a>`
  );
  await sendEmail(user.email, 'Bienvenue sur Closing+ — Votre essai est activé', html);
}

/** Email J-3 avant fin de trial */
async function sendTrialEndingEmail(user) {
  const html = baseTemplate(
    'Votre essai se termine dans 3 jours',
    `<p>Bonjour ${user.nom || ''},</p>
     <p>Votre essai gratuit Closing+ se termine bientôt. Passez à un plan payant pour continuer à recevoir des suggestions IA en temps réel.</p>
     <a href="${APP_URL}/app.html#pricing" class="btn">Choisir un plan →</a>`
  );
  await sendEmail(user.email, 'Closing+ — Votre essai se termine dans 3 jours', html);
}

/** Confirmation de paiement */
async function sendInvoiceEmail(user, montant) {
  const html = baseTemplate(
    'Paiement confirmé ✓',
    `<p>Bonjour ${user.nom || ''},</p>
     <p>Nous avons bien reçu votre paiement de <strong>${montant}</strong>. Votre abonnement Closing+ est actif.</p>
     <a href="${APP_URL}/app.html" class="btn">Accéder à l'app →</a>`
  );
  await sendEmail(user.email, 'Closing+ — Paiement confirmé', html);
}

module.exports = { sendWelcomeEmail, sendTrialEndingEmail, sendInvoiceEmail };
