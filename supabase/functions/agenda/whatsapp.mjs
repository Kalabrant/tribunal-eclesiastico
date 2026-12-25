// Devuelve null si todavía no está activada la cuenta de la API de Meta.
export function whatsappSender(env, send = fetch) {
  const { WA_PHONE_NUMBER_ID: phoneId, WA_TOKEN: token, WA_GRAPH_VERSION: version } = env;
  if (!token || !/^\d+$/.test(phoneId) || !/^v\d+\.\d+$/.test(version)) return null;
  const templates = {
    pending: env.WA_PENDING, confirmed: env.WA_CONFIRMED, reminder: env.WA_REMINDER,
    rejected: env.WA_REJECTED, cancelled: env.WA_CANCELLED
  };
  if (!templates.pending || !templates.confirmed || !templates.reminder) return null;
  return async ({ phone, kind, slot }) => {
    if (!templates[kind]) return { outcome: 'skipped' };
    const response = await send('https://graph.facebook.com/' + version + '/' + phoneId + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phone.slice(1),
        type: 'template',
        template: {
          name: templates[kind],
          language: { code: env.WA_LANGUAGE || 'es' },
          components: [{
            type: 'body',
            parameters: [
              { type: 'text', text: slot.date.split('-').reverse().join('/') },
              { type: 'text', text: slot.start + ' a. m.' }
            ]
          }]
        }
      })
    });
    if (response.status === 429 || response.status >= 500) return { outcome: 'retry' };
    if (!response.ok) return { outcome: 'failed' };
    const id = (await response.json()).messages?.[0]?.id;
    return id ? { outcome: 'sent', provider: id } : { outcome: 'failed' };
  };
}
