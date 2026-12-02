import { env } from 'cloudflare:workers';
import { handleDatasetGet, handleDatasetOptions } from '../../../lib/dataset-service.mjs';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleDatasetGet(request, env.BUCKET);
}

export function OPTIONS() { return handleDatasetOptions(); }

export function POST() {
  return Response.json({code:'DRIVE_ARCHIVE_REQUIRED',message:'กรุณาใช้หน้ารับไฟล์อัปโหลด เพื่อเก็บต้นฉบับลง Google Drive ก่อนอัปเดตข้อมูลส่วนกลาง'}, {status:405,headers:{'Cache-Control':'no-store'}});
}
