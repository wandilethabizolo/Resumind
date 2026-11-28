function escapeIcsText(value: string): string {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function formatIcsUtc(date: Date): string {
  const iso = date.toISOString();
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export function buildInterviewIcs(params: {
  interviewId: number;
  jobTitle: string;
  organizationName: string;
  candidateName: string;
  interviewType: string;
  scheduledAt: Date;
  durationMinutes?: number;
  locationOrLink?: string;
  notes?: string;
}): string {
  const start = params.scheduledAt;
  const end = new Date(start.getTime() + (params.durationMinutes ?? 45) * 60 * 1000);
  const summary = `Interview: ${params.jobTitle} — ${params.organizationName}`;
  const descriptionLines = [
    `Candidate: ${params.candidateName}`,
    `Format: ${params.interviewType}`,
    params.locationOrLink ? `Join / Location: ${params.locationOrLink}` : '',
    params.notes ? `Notes: ${params.notes}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ResuMind//Recruitment Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:resumind-interview-${params.interviewId}@resumind.app`,
    `DTSTAMP:${formatIcsUtc(new Date())}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(descriptionLines)}`,
    params.locationOrLink ? `LOCATION:${escapeIcsText(params.locationOrLink)}` : '',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .filter(Boolean)
    .join('\r\n');
}

function isAllowedWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function dispatchOutboundEmailNotification(payload: {
  toEmail: string;
  toName: string;
  subject: string;
  text: string;
  eventType: string;
}): Promise<void> {
  const webhookUrl = (process.env.OUTBOUND_EMAIL_WEBHOOK_URL || '').trim();
  if (!webhookUrl || !isAllowedWebhookUrl(webhookUrl)) return;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.OUTBOUND_EMAIL_WEBHOOK_SECRET
          ? { Authorization: `Bearer ${process.env.OUTBOUND_EMAIL_WEBHOOK_SECRET}` }
          : {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    }).finally(() => clearTimeout(timeout));
  } catch {
    // Non-blocking outbound notification hook
  }
}
