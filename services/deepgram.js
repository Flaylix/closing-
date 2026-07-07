/**
 * Service Deepgram — transcription temps réel (SDK v5)
 */
const { DeepgramClient } = require('@deepgram/sdk');

/**
 * Crée une connexion Deepgram live avec reconnexion automatique
 * @param {Function} onTranscript - (text, isFinal) => void
 * @returns {Promise<{ send: Function, close: Function }>}
 */
async function createDeepgramConnection(onTranscript) {
  let connection = null;
  let closed = false;
  let reconnectAttempts = 0;
  const MAX_RECONNECT = 5;

  const config = {
    model: 'nova-2',
    language: 'fr',
    smart_format: true,
    interim_results: true,
    endpointing: 400,
    punctuate: true,
    encoding: 'opus',
    sample_rate: 48000,
    channels: 1,
  };

  async function connect() {
    try {
      const client = new DeepgramClient({ apiKey: process.env.DEEPGRAM_API_KEY });
      connection = await client.listen.v1.connect(config);

      connection.on('open', () => {
        reconnectAttempts = 0;
        console.log('[Deepgram] Connexion établie');
      });

      connection.on('message', (data) => {
        if (data.type !== 'Results') return;
        const alt = data.channel?.alternatives?.[0];
        if (!alt?.transcript) return;
        onTranscript(alt.transcript, data.is_final ?? false);
      });

      connection.on('error', (err) => {
        console.error('[Deepgram] Erreur:', err.message || err);
      });

      connection.on('close', () => {
        console.log('[Deepgram] Connexion fermée');
        if (!closed && reconnectAttempts < MAX_RECONNECT) {
          reconnectAttempts++;
          const delay = Math.min(1000 * reconnectAttempts, 5000);
          console.log(`[Deepgram] Reconnexion dans ${delay}ms (tentative ${reconnectAttempts})`);
          setTimeout(connect, delay);
        }
      });
    } catch (err) {
      console.error('[Deepgram] Erreur connexion:', err.message);
    }
  }

  await connect();

  return {
    /** Envoie un chunk audio binaire au flux Deepgram */
    send(chunk) {
      try {
        if (connection?.readyState === 1) {
          connection.sendMedia(chunk);
        }
      } catch (err) {
        console.error('[Deepgram] Erreur envoi:', err.message);
      }
    },
    /** Ferme proprement la connexion */
    close() {
      closed = true;
      try {
        connection?.sendCloseStream?.({});
        connection?.close?.();
      } catch (_) {
        /* ignore */
      }
    },
  };
}

module.exports = { createDeepgramConnection };
