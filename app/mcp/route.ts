import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../chatgpt-auth';
import { handleMcp } from '../../lib/drive-sync-service.mjs';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) { return handleMcp(request, env.BUCKET, await getChatGPTUser()); }
