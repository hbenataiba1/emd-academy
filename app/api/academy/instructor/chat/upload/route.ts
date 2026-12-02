import { getAcademySupabaseConfig, json, readJson } from '@/lib/academy-auth';
import { requireInstructor, slugify } from '@/lib/academy-instructor';

const ALLOWED = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.docx', '.xlsx', '.pptx', '.zip', '.txt'];
const MAX_BYTES = 10 * 1024 * 1024;

// A one-time address to send a picture or a file of the chat straight to storage.
export async function POST(request: Request) {
  const auth = await requireInstructor(request);
  if (auth instanceof Response) return auth;

  const body = await readJson<{ fileName?: string; size?: number }>(request, {});
  const fileName = String(body.fileName || '').trim();
  const dot = fileName.lastIndexOf('.');
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
  if (!ALLOWED.includes(extension)) return json({ message: `This file type is not accepted (${ALLOWED.join(', ')}).` }, 400);
  if (Number(body.size) > MAX_BYTES) return json({ message: 'A file can be 10 MB at most.' }, 400);

  const config = getAcademySupabaseConfig(true);
  if (!config?.serviceRoleKey) return json({ message: 'Uploads are not available yet.' }, 503);

  const base = config.url.replace(/\/$/, '');
  const path = `chat/${auth.user.id}/${Date.now()}-${slugify(fileName.slice(0, dot)) || 'file'}${extension}`;
  const response = await fetch(`${base}/storage/v1/object/upload/sign/academy-media/${path}`, {
    method: 'POST',
    headers: { apikey: config.serviceRoleKey, authorization: `Bearer ${config.serviceRoleKey}` },
  });
  const payload = response.ok ? ((await response.json()) as { url?: string }) : null;
  if (!payload?.url) return json({ message: 'The upload could not be prepared.' }, 502);

  return json({ signedUrl: `${base}/storage/v1${payload.url}`, publicUrl: `${base}/storage/v1/object/public/academy-media/${path}` });
}
