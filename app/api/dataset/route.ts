import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../chatgpt-auth';
import { handleDatasetGet, handleDatasetOptions, handleDatasetPost } from '../../../lib/dataset-service.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleDatasetGet(request, env.BUCKET);
}

export function OPTIONS() { return handleDatasetOptions(); }

export async function POST(request: Request) {
  return handleDatasetPost(request, env.BUCKET, await getChatGPTUser());
}
