// Deploy notifications to a webhook the user configured.
// Slack and Telegram accept {"text"}; Discord wants {"content"}.
export function webhookBody(url, text) {
  return /discord(app)?\.com\/api\/webhooks/.test(url) ? { content: text } : { text };
}

export function validWebhook(url) {
  return typeof url === 'string' && /^https:\/\/[\w.-]+(:\d+)?\/[\w\-./?=&%~:+@]*$/.test(url) && url.length < 500;
}

export async function sendNotification(url, text) {
  if (!validWebhook(url)) throw new Error('Invalid webhook URL');
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(webhookBody(url, text)),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Webhook answered ${res.status} ${res.statusText}`);
}

export function deployMessage({ name, server, ok, cancelled, auto, to, duration, failedLabel, rolledBack }) {
  const secs = duration ? ` in ${Math.round(duration / 1000)}s` : '';
  const commit = to ? ` — ${to.short} ${to.subject}` : '';
  const where = server ? ` on ${server}` : '';
  if (ok) return `✅ ${name} deployed${where}${commit}${secs}${auto ? ' (automatic)' : ''}`;
  if (cancelled) return `⏹ ${name} deploy cancelled${where}`;
  return `❌ ${name} deploy failed${where}${failedLabel ? ` at “${failedLabel}”` : ''}${rolledBack ? ' — rolled back to the previous release' : ''}${auto ? ' (automatic)' : ''}`;
}
