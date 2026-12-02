import dashboard from '../dashboard.html?raw';

export function GET() {
  return new Response(dashboard, {
    headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control':'no-store'},
  });
}
