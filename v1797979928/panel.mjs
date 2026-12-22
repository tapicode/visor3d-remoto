import http from 'node:http';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { iguales } from './comun.mjs';
import { buscarNavegador, navegadores, matar, SIN_FRENO } from './navegador.mjs';

export async function abrirPanel({ html, perfil, estado, captura, accion, marcos = [] }) {
  const token = randomBytes(24).toString('hex');
  let origen = '', ventana = null;
  const servidor = http.createServer((req, res) => {
    const fin = (codigo, tipo, cuerpo) => { res.writeHead(codigo, { 'Content-Type': tipo, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'microphone=(self ' + marcos.map((m) => '"' + m + '"').join(' ') + '), camera=(), geolocation=()', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; connect-src 'self'; frame-src " + marcos.join(' ') + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" }); res.end(cuerpo); };
    const json = (codigo, o) => fin(codigo, 'application/json; charset=utf-8', JSON.stringify(o));
    const host = origen.slice(7), o = req.headers.origin;
    if (req.headers.host !== host || (o !== undefined && o !== origen) || (req.method === 'POST' && o !== origen)) return json(403, { error: 'no permitido' });
    if (req.method === 'GET' && req.url === '/') return fin(200, 'text/html; charset=utf-8', fs.readFileSync(html));
    if (!iguales(req.headers['x-token'], token)) return json(403, { error: 'no permitido' });
    if (req.method === 'GET' && req.url === '/api/estado') return estado().then((x) => json(200, x), () => json(500, {}));
    if (req.method === 'GET' && req.url === '/api/captura') return captura() ? fin(200, 'image/jpeg', captura()) : json(404, {});
    if (req.method !== 'POST' || req.url !== '/api/accion') return json(404, { error: 'no existe' });
    let t = '';
    req.on('data', (c) => { t += c; if (t.length > 4096) req.destroy(); });
    req.on('end', async () => { try { json(200, await accion(JSON.parse(t))); } catch (e) { json(400, { error: e.message }); } });
  });
  await new Promise((ok) => {
    servidor.once('error', () => servidor.listen(0, '127.0.0.1', ok));
    servidor.listen(Number(process.env.V3D_PANEL_PUERTO || 47831), '127.0.0.1', ok);
  });
  origen = 'http://127.0.0.1:' + servidor.address().port;
  const mostrar = () => {
    if (process.env.V3D_PRUEBA_PANEL) return fs.writeFileSync(process.env.V3D_PRUEBA_PANEL, origen + '/#' + token);
    const p = spawn(buscarNavegador(), ['--app=' + origen + '/#' + token, '--user-data-dir=' + perfil, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--window-size=1366,768', ...SIN_FRENO], { stdio: 'ignore' });
    if (!ventana || ventana.exitCode !== null) { ventana = p; navegadores.add(p); p.on('exit', () => navegadores.delete(p)); }
  };
  mostrar();
  return { origen, mostrar, cerrar: () => { if (ventana) matar(ventana); servidor.close(); } };
}
