/**
 * Closing+ — Serveur Express principal
 * Auth JWT, WebSocket transcription, Stripe, sessions
 */
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');
const http = require('http');
const { WebSocketServer } = require('ws');
const { createDeepgramConnection } = require('./services/deepgram');
const { analyseTranscript, genererResume, clearPromptCache } = require('./services/claude');
const { sendWelcomeEmail, sendInvoiceEmail } = require('./services/brevo');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

const PORT = process.env.PORT || 6985;
const JWT_SECRET = process.env.JWT_SECRET || 'closing_plus_secret_2025';

const supabase = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)
  : null;

if (!supabase) {
  console.warn('[Closing+] SUPABASE_URL et SUPABASE_SERVICE_KEY requis dans .env');
}
const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;

// Tarifs Stripe (en centimes EUR)
const PLANS = {
  starter: { name: 'Starter', amount: 2900 },
  pro: { name: 'Pro', amount: 4900 },
};

// ── Stripe webhook (body brut requis) ──
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe non configuré' });

  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET || ''
    );
  } catch (err) {
    console.error('[Stripe] Webhook invalide:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const userId = session.metadata?.userId;
      const plan = session.metadata?.plan || 'starter';

      if (userId) {
        await supabase.from('users').update({ plan }).eq('id', userId);

        await supabase.from('subscriptions').upsert({
          user_id: userId,
          stripe_subscription_id: session.subscription,
          plan,
          status: 'active',
          current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        }, { onConflict: 'user_id' });

        const { data: user } = await supabase.from('users').select('email, nom').eq('id', userId).single();
        if (user) {
          const montant = plan === 'pro' ? '49€/mois' : '29€/mois';
          await sendInvoiceEmail(user, montant);
        }
      }
    }

    if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
      const sub = event.data.object;
      const status = sub.status;
      const { data: users } = await supabase
        .from('users')
        .select('id')
        .eq('stripe_customer_id', sub.customer)
        .limit(1);

      if (users?.[0]) {
        const plan = status === 'active' ? (sub.metadata?.plan || 'starter') : 'trial';
        await supabase.from('users').update({ plan: status === 'active' ? plan : 'expired' }).eq('id', users[0].id);
        await supabase.from('subscriptions').update({ status, plan }).eq('user_id', users[0].id);
      }
    }
  } catch (err) {
    console.error('[Stripe] Erreur traitement webhook:', err.message);
  }

  res.json({ received: true });
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static('.'));

// ── Middleware auth JWT ──
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Non autorisé — token manquant' });
  }
  try {
    req.user = jwt.verify(authHeader.slice(7), JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Token invalide ou expiré' });
  }
}

function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}

// ── ROUTES AUTH ──

/** Inscription + trial 14 jours */
app.post('/api/auth/register', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré — renseignez .env' });
  try {
    const { email, password, nom } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email et mot de passe requis' });
    }

    const { data: existing } = await supabase.from('users').select('id').eq('email', email).single();
    if (existing) {
      return res.status(409).json({ error: 'Cet email est déjà utilisé' });
    }

    const password_hash = await bcrypt.hash(password, 12);
    const trial_ends_at = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();

    const { data: user, error } = await supabase
      .from('users')
      .insert({ email, password_hash, nom: nom || '', plan: 'trial', trial_ends_at })
      .select('id, email, nom, plan, trial_ends_at, created_at')
      .single();

    if (error) throw error;

    await sendWelcomeEmail(user);
    const token = signToken(user);
    res.json({ success: true, token, user });
  } catch (err) {
    console.error('[Auth] Register:', err.message);
    res.status(500).json({ error: 'Erreur lors de l\'inscription' });
  }
});

/** Connexion */
app.post('/api/auth/login', async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré — renseignez .env' });
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email et mot de passe requis' });
    }

    const { data: user, error } = await supabase
      .from('users')
      .select('*')
      .eq('email', email)
      .single();

    if (error || !user) {
      return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    }

    const token = signToken(user);
    const { password_hash, ...safeUser } = user;
    res.json({ success: true, token, user: safeUser });
  } catch (err) {
    console.error('[Auth] Login:', err.message);
    res.status(500).json({ error: 'Erreur lors de la connexion' });
  }
});

/** Profil utilisateur connecté */
app.get('/api/auth/me', authMiddleware, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré' });
  try {
    const { data: user, error } = await supabase
      .from('users')
      .select('id, email, nom, plan, trial_ends_at, stripe_customer_id, created_at')
      .eq('id', req.user.id)
      .single();

    if (error || !user) {
      return res.status(404).json({ error: 'Utilisateur introuvable' });
    }

    const { data: profil } = await supabase
      .from('profils_business')
      .select('*')
      .eq('user_id', req.user.id)
      .single();

    res.json({ user, profil: profil || null });
  } catch (err) {
    console.error('[Auth] Me:', err.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── ROUTES ONBOARDING ──

/** Mise à jour profil de base */
app.patch('/api/auth/profile', authMiddleware, async (req, res) => {
  if (!supabase) return res.status(503).json({ error: 'Supabase non configuré' });
  try {
    const { nom } = req.body;
    const { error } = await supabase.from('users').update({ nom }).eq('id', req.user.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    console.error('[Auth] Profile:', err.message);
    res.status(500).json({ error: 'Erreur mise à jour profil' });
  }
});

/** Sauvegarde profil business */
app.post('/api/onboarding', authMiddleware, async (req, res) => {
  try {
    const {
      secteur, activite, produit_principal, prix_produit,
      cible_client, objections_courantes, arguments_cles, style_vente,
    } = req.body;

    const payload = {
      user_id: req.user.id,
      secteur,
      activite,
      produit_principal,
      prix_produit,
      cible_client,
      objections_courantes: objections_courantes || [],
      arguments_cles: arguments_cles || [],
      style_vente,
      onboarding_complete: true,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from('profils_business')
      .upsert(payload, { onConflict: 'user_id' });

    if (error) throw error;

    clearPromptCache(req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[Onboarding] Save:', err.message);
    res.status(500).json({ error: 'Erreur lors de la sauvegarde' });
  }
});

/** Récupère profil business */
app.get('/api/onboarding', authMiddleware, async (req, res) => {
  try {
    const { data: profil, error } = await supabase
      .from('profils_business')
      .select('*')
      .eq('user_id', req.user.id)
      .single();

    if (error && error.code !== 'PGRST116') throw error;
    res.json({ profil: profil || null });
  } catch (err) {
    console.error('[Onboarding] Get:', err.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── ROUTES SESSIONS ──

/** Démarre une session d'appel */
app.post('/api/sessions/start', authMiddleware, async (req, res) => {
  try {
    const { data: session, error } = await supabase
      .from('sessions_appel')
      .insert({ user_id: req.user.id })
      .select('id')
      .single();

    if (error) throw error;
    res.json({ sessionId: session.id });
  } catch (err) {
    console.error('[Sessions] Start:', err.message);
    res.status(500).json({ error: 'Impossible de démarrer la session' });
  }
});

/** Termine une session et génère le résumé */
app.post('/api/sessions/end', authMiddleware, async (req, res) => {
  try {
    const { sessionId, transcript, duree } = req.body;

    const { data: profil } = await supabase
      .from('profils_business')
      .select('*')
      .eq('user_id', req.user.id)
      .single();

    const { data: userData } = await supabase
      .from('users')
      .select('nom')
      .eq('id', req.user.id)
      .single();

    const resumeData = await genererResume(transcript, profil);

    const resumeText = JSON.stringify(resumeData);
    const nb_objections = resumeData.objections?.length || 0;
    const nb_signaux_achat = resumeData.signaux?.length || 0;

    await supabase
      .from('sessions_appel')
      .update({
        ended_at: new Date().toISOString(),
        duree_secondes: duree || 0,
        transcript,
        nb_objections,
        nb_signaux_achat,
        resume: resumeText,
        score_appel: resumeData.score || 50,
      })
      .eq('id', sessionId)
      .eq('user_id', req.user.id);

    res.json({
      resume: resumeData,
      score: resumeData.score,
    });
  } catch (err) {
    console.error('[Sessions] End:', err.message);
    res.status(500).json({ error: 'Erreur lors de la clôture de session' });
  }
});

/** Historique des 20 dernières sessions */
app.get('/api/sessions', authMiddleware, async (req, res) => {
  try {
    const { data: sessions, error } = await supabase
      .from('sessions_appel')
      .select('id, started_at, ended_at, duree_secondes, score_appel, resume, nb_objections, nb_signaux_achat')
      .eq('user_id', req.user.id)
      .order('started_at', { ascending: false })
      .limit(20);

    if (error) throw error;
    res.json({ sessions: sessions || [] });
  } catch (err) {
    console.error('[Sessions] List:', err.message);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── ROUTES STRIPE ──

/** Crée une session Checkout Stripe */
app.post('/api/stripe/create-checkout', authMiddleware, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe non configuré' });

  try {
    const { plan } = req.body;
    if (!PLANS[plan]) {
      return res.status(400).json({ error: 'Plan invalide (starter ou pro)' });
    }

    const { data: user } = await supabase
      .from('users')
      .select('email, stripe_customer_id')
      .eq('id', req.user.id)
      .single();

    let customerId = user?.stripe_customer_id;

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        metadata: { userId: req.user.id },
      });
      customerId = customer.id;
      await supabase.from('users').update({ stripe_customer_id: customerId }).eq('id', req.user.id);
    }

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      line_items: [{
        price_data: {
          currency: 'eur',
          product_data: { name: `Closing+ ${PLANS[plan].name}` },
          unit_amount: PLANS[plan].amount,
          recurring: { interval: 'month' },
        },
        quantity: 1,
      }],
      success_url: `${process.env.APP_URL || 'http://localhost:6985'}/app.html?success=1`,
      cancel_url: `${process.env.APP_URL || 'http://localhost:6985'}/app.html?cancel=1`,
      metadata: { userId: req.user.id, plan },
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('[Stripe] Checkout:', err.message);
    res.status(500).json({ error: 'Erreur création paiement' });
  }
});

/** Portail client Stripe */
app.get('/api/stripe/portal', authMiddleware, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Stripe non configuré' });

  try {
    const { data: user } = await supabase
      .from('users')
      .select('stripe_customer_id')
      .eq('id', req.user.id)
      .single();

    if (!user?.stripe_customer_id) {
      return res.status(400).json({ error: 'Aucun abonnement actif' });
    }

    const portalSession = await stripe.billingPortal.sessions.create({
      customer: user.stripe_customer_id,
      return_url: `${process.env.APP_URL || 'http://localhost:6985'}/app.html`,
    });

    res.json({ url: portalSession.url });
  } catch (err) {
    console.error('[Stripe] Portal:', err.message);
    res.status(500).json({ error: 'Erreur portail Stripe' });
  }
});

// ── WebSocket upgrade avec auth JWT ──
server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);

  if (url.pathname !== '/ws/transcribe') {
    socket.destroy();
    return;
  }

  const token = url.searchParams.get('token');
  if (!token) {
    socket.destroy();
    return;
  }

  try {
    const user = jwt.verify(token, JWT_SECRET);
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, user);
    });
  } catch {
    socket.destroy();
  }
});

/** WebSocket transcription temps réel */
wss.on('connection', async (ws, user) => {
  console.log(`[WS] Connexion user ${user.id}`);

  let profil = null;
  let nomUser = '';
  const historique = [];
  let dgConn = null;

  try {
    const [{ data: p }, { data: u }] = await Promise.all([
      supabase.from('profils_business').select('*').eq('user_id', user.id).single(),
      supabase.from('users').select('nom').eq('id', user.id).single(),
    ]);
    profil = p;
    nomUser = u?.nom || '';
  } catch (err) {
    console.error('[WS] Erreur chargement profil:', err.message);
  }

  dgConn = await createDeepgramConnection(async (text, isFinal) => {
    if (isFinal) historique.push(text);

    ws.send(JSON.stringify({ type: 'transcript', transcript: text, isFinal }));

    if (isFinal && text.trim()) {
      const suggestion = await analyseTranscript(text, profil, historique, user.id, nomUser);
      if (suggestion) {
        ws.send(JSON.stringify({ type: 'suggestion', suggestion, transcript: text, isFinal: true }));
      }
    }
  });

  ws.on('message', (data) => {
    if (Buffer.isBuffer(data) || data instanceof ArrayBuffer) {
      dgConn.send(Buffer.from(data));
    }
  });

  ws.on('close', () => {
    console.log(`[WS] Déconnexion user ${user.id}`);
    dgConn?.close();
  });

  ws.on('error', (err) => {
    console.error('[WS] Erreur:', err.message);
    dgConn?.close();
  });

  ws.send(JSON.stringify({ type: 'connected', message: 'Prêt à transcrire' }));
});

// ── Démarrage ──
server.listen(PORT, () => {
  console.log(`\n  Closing+ → http://localhost:${PORT}\n`);
});
