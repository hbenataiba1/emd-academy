import { cleanEnv, json, readJson } from '@/lib/academy-auth';
import { alertInstructor } from '@/lib/instructor-chat';

export const dynamic = 'force-dynamic';

// Called by the CRM after the team answers in the instructor chat: the instructor is told by email
// when they are not connected. Protected by the same shared secret as the other notifications.
export async function POST(request: Request) {
  const secret = cleanEnv(process.env.ACADEMY_NOTIFY_SECRET);
  if (!secret || request.headers.get('x-academy-secret') !== secret) {
    return json({ message: 'Not allowed.' }, 401);
  }

  const body = await readJson<{ instructorId?: string }>(request, {});
  if (!body.instructorId) return json({ message: 'Missing instructor.' }, 400);

  const result = await alertInstructor(body.instructorId);
  return json({ sent: Boolean(result.sent), reason: 'reason' in result ? result.reason : undefined });
}
