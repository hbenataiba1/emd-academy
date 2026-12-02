// The chat between instructors and the team: shared server helpers.
import { academyRestFetch, cleanEnv, getAcademySupabaseConfig } from '@/lib/academy-auth';
import { sendAcademyEmail } from '@/lib/academy-email';
import { SITE, escapeHtml, layout } from '@/lib/academy-email-templates';

export type ChatAttachment = { name: string; url: string; type: string; size: number };

export type ChatMessage = {
  id: string;
  sender: 'instructor' | 'team';
  sender_name: string | null;
  body: string;
  attachments: ChatAttachment[];
  created_at: string;
  read_at: string | null;
};

type Presence = {
  instructor_seen_at: string | null;
  team_seen_at: string | null;
  instructor_emailed_at: string | null;
  team_emailed_at: string | null;
};

const TEAM_INBOX = 'contacts@easymedicaldevice.com';
const CRM_URL = 'https://crm.easymedicaldevice.com';
/** After this long without any sign, a side is considered away. */
const AWAY_MS = { instructor: 2 * 60_000, team: 60_000 };
/** Never more than one alert email in this time, unless the person came back in between. */
const QUIET_MS = 15 * 60_000;

export const MAX_ATTACHMENTS = 5;

export async function getPresence(instructorId: string): Promise<Presence | null> {
  const response = await academyRestFetch(
    `instructor_chat_presence?select=instructor_seen_at,team_seen_at,instructor_emailed_at,team_emailed_at&instructor_id=eq.${encodeURIComponent(instructorId)}&limit=1`,
    { useServiceRole: true },
  );
  return response.ok ? (((await response.json()) as Presence[])[0] ?? null) : null;
}

export async function setPresence(instructorId: string, patch: Partial<Presence>) {
  await academyRestFetch('instructor_chat_presence?on_conflict=instructor_id', {
    method: 'POST',
    body: JSON.stringify({ instructor_id: instructorId, ...patch }),
    prefer: 'resolution=merge-duplicates,return=minimal',
    useServiceRole: true,
  });
}

/** Only files that were uploaded to our own chat folder are accepted. */
export function cleanAttachments(input: unknown, instructorId: string): ChatAttachment[] {
  const config = getAcademySupabaseConfig(true);
  if (!config || !Array.isArray(input)) return [];
  const prefix = `${config.url.replace(/\/$/, '')}/storage/v1/object/public/academy-media/chat/${instructorId}/`;
  return input
    .slice(0, MAX_ATTACHMENTS)
    .map((item) => item as Partial<ChatAttachment>)
    .filter((item) => typeof item.url === 'string' && item.url.startsWith(prefix))
    .map((item) => ({
      name: String(item.name || 'file').slice(0, 160),
      url: String(item.url),
      type: String(item.type || '').slice(0, 80),
      size: Math.max(0, Number(item.size) || 0),
    }));
}

function shouldEmail(seenAt: string | null | undefined, emailedAt: string | null | undefined, awayMs: number) {
  const now = Date.now();
  const seen = seenAt ? new Date(seenAt).getTime() : 0;
  if (now - seen < awayMs) return false; // the person is here: the chat shows the message
  const emailed = emailedAt ? new Date(emailedAt).getTime() : 0;
  return now - emailed > QUIET_MS || seen > emailed;
}

const preview = (body: string, files: number) => (body.trim() ? body.trim().slice(0, 400) : `${files} file${files === 1 ? '' : 's'} sent`);

function quoted(text: string) {
  return `<div style="margin:0 0 16px;padding:12px 16px;border-left:4px solid #7c3aed;background:#faf8ff;white-space:pre-wrap;">${escapeHtml(text)}</div>`;
}

/** An instructor wrote: the team gets an email (when nobody is looking at the chat in the CRM). */
export async function alertTeam(input: { instructorId: string; name: string; email: string; body: string; files: number }) {
  const presence = await getPresence(input.instructorId);
  if (!shouldEmail(presence?.team_seen_at, presence?.team_emailed_at, AWAY_MS.team)) return;

  const href = `${cleanEnv(process.env.CRM_APP_URL) || CRM_URL}/emd-academy/academy/chat?instructor=${encodeURIComponent(input.instructorId)}`;
  const text = preview(input.body, input.files);
  const result = await sendAcademyEmail({
    to: cleanEnv(process.env.ACADEMY_CONTACT_INBOX) || TEAM_INBOX,
    subject: `[Academy chat] New message from ${input.name}`,
    html: layout({
      preview: text.slice(0, 120),
      eyebrow: 'Instructor chat',
      title: `New message from ${input.name}`,
      content: `<p style="margin:0 0 16px;">${escapeHtml(input.name)} (${escapeHtml(input.email)}) wrote in the instructor chat:</p>${quoted(text)}<p style="margin:0;">Answer from the CRM: the instructor sees your reply in the chat.</p>`,
      cta: { label: 'Open the chat in the CRM', href },
    }),
    text: `${input.name} (${input.email}) wrote in the instructor chat:\n\n${text}\n\nAnswer from the CRM: ${href}`,
    templateKey: 'chat-alert-team',
    templateName: 'Chat alert for the team',
    metadata: { instructor_id: input.instructorId },
  });
  if (result.sent) await setPresence(input.instructorId, { team_emailed_at: new Date().toISOString() });
}

/** The team answered: the instructor gets an email with a link to the messages, unless they are connected. */
export async function alertInstructor(instructorId: string) {
  const presence = await getPresence(instructorId);
  if (!shouldEmail(presence?.instructor_seen_at, presence?.instructor_emailed_at, AWAY_MS.instructor)) {
    const seen = presence?.instructor_seen_at ? new Date(presence.instructor_seen_at).getTime() : 0;
    return { sent: false, reason: Date.now() - seen < AWAY_MS.instructor ? 'connected' : 'already_emailed' };
  }

  const [instructorResponse, messageResponse] = await Promise.all([
    academyRestFetch(`instructors?select=full_name,email&user_id=eq.${encodeURIComponent(instructorId)}&limit=1`, { useServiceRole: true }),
    academyRestFetch(
      `instructor_chat_messages?select=body,attachments&instructor_id=eq.${encodeURIComponent(instructorId)}&sender=eq.team&read_at=is.null&order=created_at.desc&limit=1`,
      { useServiceRole: true },
    ),
  ]);
  const instructor = instructorResponse.ok ? ((await instructorResponse.json()) as { full_name: string; email: string }[])[0] : null;
  const message = messageResponse.ok ? ((await messageResponse.json()) as { body: string; attachments: ChatAttachment[] }[])[0] : null;
  if (!instructor?.email || !message) return { sent: false, reason: 'nothing_to_tell' };

  const first = (instructor.full_name || '').trim().split(/\s+/)[0] || 'there';
  const href = `${SITE}/academy/instructor?chat=open`;
  const text = preview(message.body, message.attachments?.length || 0);
  const result = await sendAcademyEmail({
    to: instructor.email,
    subject: 'The Academy team sent you a message',
    html: layout({
      preview: text.slice(0, 120),
      eyebrow: 'New message',
      title: 'You have a new message',
      content: `<p style="margin:0 0 16px;">Hi ${escapeHtml(first)}, our team answered you in the chat of your instructor space:</p>${quoted(text)}`,
      cta: { label: 'See my messages', href },
    }),
    text: `Hi ${first}, our team answered you in the chat of your instructor space:\n\n${text}\n\nSee your messages: ${href}`,
    templateKey: 'chat-alert-instructor',
    templateName: 'Chat alert for the instructor',
    recipientName: instructor.full_name,
    recipientUserId: instructorId,
  });
  if (result.sent) {
    await setPresence(instructorId, { instructor_emailed_at: new Date().toISOString() });
    if (result.logId) {
      await academyRestFetch(
        `instructor_chat_messages?instructor_id=eq.${encodeURIComponent(instructorId)}&sender=eq.team&read_at=is.null&email_log_id=is.null`,
        { method: 'PATCH', body: JSON.stringify({ email_log_id: result.logId }), prefer: 'return=minimal', useServiceRole: true },
      );
    }
  }
  return result;
}
