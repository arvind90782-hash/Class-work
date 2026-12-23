export interface AdminAlertPayload {
  event: string;
  actor: string;
  summary: string;
  details?: Record<string, string | number | null | undefined>;
}

interface AlertTarget {
  email: string;
  apiKey: string;
}

export function getAdminAlertTargets(): AlertTarget[] {
  const targets: AlertTarget[] = [];
  const arvindKey = process.env.RESEND_API_KEY_ARVIND?.trim();
  const adminKey = process.env.RESEND_API_KEY_ADMIN?.trim();

  if (arvindKey) {
    targets.push({ email: 'arvind90782@gmail.com', apiKey: arvindKey });
  }
  if (adminKey) {
    targets.push({ email: 'classwork.admin@gmail.com', apiKey: adminKey });
  }

  // Optional single-key fallback if a verified custom domain key is provided
  const sharedKey = process.env.RESEND_API_KEY?.trim();
  if (targets.length === 0 && sharedKey) {
    const raw = process.env.ADMIN_ALERT_EMAILS?.trim() || 'classwork.admin@gmail.com,arvind90782@gmail.com';
    for (const email of raw.split(',').map((e) => e.trim()).filter((e) => e.includes('@'))) {
      targets.push({ email, apiKey: sharedKey });
    }
  }
  return targets;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildHtmlBody(payload: AdminAlertPayload): string {
  const rows = Object.entries(payload.details || {})
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 10px;border:1px solid #E8E0D5;font-weight:600;color:#603132;">${escapeHtml(k)}</td><td style="padding:6px 10px;border:1px solid #E8E0D5;color:#2C1B1B;">${escapeHtml(String(v))}</td></tr>`
    )
    .join('');

  return `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;border:1px solid #E8E0D5;border-radius:12px;overflow:hidden;background:#FAF8F5;">
      <div style="background:#603132;color:#FFFFFF;padding:16px 20px;">
        <div style="font-size:12px;color:#D7B56D;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;">Sangrah · Class 5E Alert</div>
        <h2 style="margin:4px 0 0;font-size:18px;">${escapeHtml(payload.event)}</h2>
      </div>
      <div style="padding:18px 20px;background:#FFFFFF;">
        <p style="margin:0 0 12px;font-size:14px;color:#2C1B1B;"><strong>By:</strong> ${escapeHtml(payload.actor)}</p>
        <p style="margin:0 0 14px;font-size:14px;color:#4A3E3A;line-height:1.5;">${escapeHtml(payload.summary)}</p>
        ${rows ? `<table style="width:100%;border-collapse:collapse;font-size:13px;">${rows}</table>` : ''}
      </div>
      <div style="padding:12px 20px;font-size:11px;color:#6B5E58;border-top:1px solid #E8E0D5;">
        Sent automatically by संग्रह (Sangrah) Class 5E Digital Notebook
      </div>
    </div>
  `;
}

/**
 * Sends admin activity alerts via Resend (Gmail) and ntfy.sh (free mobile push).
 * Awaits delivery (capped at 2.5s) so Vercel serverless functions do not freeze before fetch completes.
 * Never throws so primary user actions never fail if alert delivery fails.
 */
export async function notifyAdminsOfActivity(payload: AdminAlertPayload): Promise<void> {
  try {
    const targets = getAdminAlertTargets();
    const from = process.env.ALERT_FROM_EMAIL?.trim() || 'Sangrah Class 5E <onboarding@resend.dev>';
    const subject = `[Sangrah 5E] ${payload.event}`;
    const html = buildHtmlBody(payload);

    const jobs: Array<Promise<unknown>> = targets.map((target) =>
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${target.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [target.email],
          subject,
          html,
        }),
      })
    );

    const ntfyTopic = process.env.NTFY_ADMIN_TOPIC?.trim();
    if (ntfyTopic) {
      const cleanTopic = ntfyTopic.replace(/^https?:\/\/ntfy\.sh\//i, '').replace(/^\/+|\/+$/g, '');
      if (cleanTopic) {
        jobs.push(
          fetch(`https://ntfy.sh/${encodeURIComponent(cleanTopic)}`, {
            method: 'POST',
            headers: {
              Title: `${payload.event} — Sangrah 5E`,
              Priority: 'high',
              Tags: 'mortar_board,bell',
            },
            body: `${payload.actor}: ${payload.summary}`,
          })
        );
      }
    }

    if (jobs.length === 0) return;

    await Promise.race([
      Promise.allSettled(jobs),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
  } catch {
    // Non-blocking alert: never fail primary request
  }
}
