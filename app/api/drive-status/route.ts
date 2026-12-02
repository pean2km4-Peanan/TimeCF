import { env } from 'cloudflare:workers';
import { handleDriveStatus } from '../../../lib/drive-sync-service.mjs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) { return handleDriveStatus(request, env.BUCKET); }
