import { after } from 'next/server';

import { academyRestFetch, json, readJson } from '@/lib/academy-auth';
import { requireInstructor } from '@/lib/academy-instructor';
import { alertTeam, cleanAttachments, setPresence, type ChatMessage } from '@/lib/instructor-chat';

export const dynamic = 'force-dynamic';

const COLUMNS = 'id,sender,sender_name,body,attachments,created_at,read_at';
const MAX_PER_MINUTE = 20;

// The instructor's conversation. "?open=1" when the chat window is open: the team's messages are then read.
export async function GET(request: Request) {
  const auth = await requireInstructor(request);
  if (auth instanceof Response) return auth;

  const id = encodeURIComponent(auth.user.id);
  const open = new URL(request.url).searchParams.get('open') === '1';
  // asking means the instructor is connected right now
  await setPresence(auth.user.id, { instructor_seen_at: new Date().toISOString() });

  const response = await academyRestFetch(
    `instructor_chat_messages?select=${COLUMNS}&instructor_id=eq.${id}&order=created_at.desc&limit=200`,
    { useServiceRole: true },
  );
  if (!response.ok) return json({ available: false, messages: [], unread: 0 });

  const messages = ((await response.json()) as ChatMessage[]).reverse();
  const unread = messages.filter((message) => message.sender === 'team' && !message.read_at).length;

  if (open && unread > 0) {
    await academyRestFetch(`instructor_chat_messages?instructor_id=eq.${id}&sender=eq.team&read_at=is.null`, {
      method: 'PATCH',
      body: JSON.stringify({ read_at: new Date().toISOString() }),
      prefer: 'return=minimal',
      useServiceRole: true,
    });
  }

  return json({ available: true, messages: open ? messages : [], unread: open ? 0 : unread });
}

export async function POST(request: Request) {
  const auth = await requireInstructor(request);
  if (auth instanceof Response) return auth;

  const body = await readJson<{ body?: string; attachments?: unknown }>(request, {});
  const text = String(body.body || '').trim().slice(0, 4000);
  const attachments = cleanAttachments(body.attachments, auth.user.id);
  if (!text && attachments.length === 0) return json({ message: 'Write a message or add a file.' }, 400);

  const id = encodeURIComponent(auth.user.id);
  const since = new Date(Date.now() - 60_000).toISOString();
  const recent = await academyRestFetch(
    `instructor_chat_messages?select=id&instructor_id=eq.${id}&sender=eq.instructor&created_at=gte.${encodeURIComponent(since)}`,
    { useServiceRole: true },
  );
  if (recent.ok && ((await recent.json()) as unknown[]).length >= MAX_PER_MINUTE) {
    return json({ message: 'Please wait a moment before sending more messages.' }, 429);
  }

  const name = auth.instructor.full_name || auth.user.email;
  const saved = await academyRestFetch('instructor_chat_messages', {
    method: 'POST',
    body: JSON.stringify({ instructor_id: auth.user.id, sender: 'instructor', sender_name: name, body: text, attachments }),
    prefer: 'return=representation',
    useServiceRole: true,
  });
  if (!saved.ok) return json({ message: 'Your message could not be sent.' }, 502);

  const message = ((await saved.json()) as ChatMessage[])[0];
  // the email to the team goes out after the answer, so the chat stays fast
  after(() => alertTeam({ instructorId: auth.user.id, name, email: auth.user.email, body: text, files: attachments.length }));

  return json({ message_sent: message });
}
