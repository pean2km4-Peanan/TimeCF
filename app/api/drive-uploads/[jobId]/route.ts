import { env } from 'cloudflare:workers';
import { getChatGPTUser } from '../../../chatgpt-auth';
import { handleStageUpload } from '../../../../lib/drive-sync-service.mjs';
export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) { const { jobId } = await context.params; return handleStageUpload(request, env.BUCKET, await getChatGPTUser(), jobId); }
