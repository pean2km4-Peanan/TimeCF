import { env } from 'cloudflare:workers';
import { handleTicketDownload, handleTicketUpload } from '../../../../lib/drive-sync-service.mjs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ ticket: string }> };
export async function GET(request: Request, context: Context) { const { ticket } = await context.params; return handleTicketDownload(request, env.BUCKET, ticket); }
export async function POST(request: Request, context: Context) { const { ticket } = await context.params; return handleTicketUpload(request, env.BUCKET, ticket); }
