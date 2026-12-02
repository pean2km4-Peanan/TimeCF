import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { handleSession } from '../../../lib/dataset-service.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleSession(request, env.BUCKET, await getChatGPTUser());
}
