import fs from 'node:fs';
import path from 'node:path';
import { createPublicKey, verify } from 'node:crypto';
import { sha, nombreArchivo, NOMBRE as NOMBRE_PRODUCTO } from './comun.mjs';

function base(repositorio) {
  const r = String(repositorio || '').trim().replace(/\/+$/, '');
  if (!r) return null;
  if (/^[\w.-]+\/[\w.-]+$/.test(r)) return `https://raw.githubusercontent.com/${r}/main`;
  const g = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(\.git)?$/.exec(r);
  if (g) return `https://raw.githubusercontent.com/${g[1]}/${g[2]}/main`;
  if (/^https:\/\/raw\.githubusercontent\.com\/[\w./-]+$/.test(r) && !r.includes('..')) return r;
  if (process.env.V3D_PRUEBA_REPOSITORIO && r === process.env.V3D_PRUEBA_REPOSITORIO && /^http:\/\/127\.0\.0\.1:\d+/.test(r)) return r;
  throw new Error('el repositorio debe ser de GitHub (usuario/nombre)');
}

async function bajar(url, max) {
  let r;
  try { r = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(90000) }); }
  catch { throw new Error('no pude conectar con el repositorio'); }
  if (r.status !== 200) throw new Error('el repositorio respondió HTTP ' + r.status);
  const partes = [];
  let n = 0;
  for await (const c of r.body) {
    n += c.length;
    if (n > max) throw new Error('archivo demasiado grande');
    partes.push(c);
  }
  return Buffer.concat(partes);
}

const leer = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };

export function numeroMaximo(raiz, version) {
  const a = Number(leer(path.join(raiz, 'numero-maximo.txt'))) || 0;
  let b = 0;
  try { b = Number(JSON.parse(fs.readFileSync(path.join(raiz, 'versiones', version, 'manifiesto.json'), 'utf8')).numero) || 0; } catch {}
  return Math.max(a, b);
}
function subirMaximo(raiz, numero) {
  const f = path.join(raiz, 'numero-maximo.txt');
  if (numero <= (Number(leer(f)) || 0)) return;
  fs.writeFileSync(f + '.tmp', String(numero));
  fs.renameSync(f + '.tmp', f);
}

export function comprobarManifiesto(raiz, bytes, firma) {
  const publica = createPublicKey(fs.readFileSync(path.join(raiz, 'clave-publica.pem')));
  if (!verify(null, bytes, publica, Buffer.from(String(firma).trim(), 'base64'))) throw new Error('la firma de la actualización no es válida');
  const m = JSON.parse(bytes.toString('utf8'));
  if (m.producto !== NOMBRE_PRODUCTO && m.producto !== undefined) throw new Error('la actualización es de otro programa');
  if (!Number.isSafeInteger(m.numero) || !/^[\w-]{1,60}$/.test(m.version) || !m.archivos?.['equipo.mjs'] || !Object.keys(m.archivos).every((a) => nombreArchivo(a) && a !== 'sana')) throw new Error('manifiesto no válido');
  return m;
}

export async function prepararActualizacion({ raiz, version, repositorio }) {
  const b = base(repositorio);
  if (!b) return { mensaje: 'aún no hay repositorio configurado' };
  const bytes = await bajar(b + '/version.json', 65536);
  const firma = await bajar(b + '/version.json.sig', 1024);
  const m = comprobarManifiesto(raiz, bytes, firma.toString('utf8'));
  const actual = numeroMaximo(raiz, version);
  if (!actual) return { mensaje: 'no sé qué versión está instalada; vuelve a instalar para poder actualizar' };
  subirMaximo(raiz, actual);
  if (m.version === version) return { mensaje: 'ya tienes la última versión' };
  if (m.numero < actual) return { mensaje: 'rechazada: la versión publicada es anterior a la instalada' };
  if (m.version === leer(path.join(raiz, 'mala.txt'))) return { mensaje: 'la versión ' + m.version + ' ya falló al arrancar; espero una nueva' };
  const dir = path.join(raiz, 'versiones', m.version), tmp = dir + '.tmp';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const [a, h] of Object.entries(m.archivos)) {
    const datos = await bajar(`${b}/${m.version}/${a}`, 4 * 1024 * 1024);
    if (sha(datos) !== h) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('el archivo ' + a + ' no coincide con su hash'); }
    fs.writeFileSync(path.join(tmp, a), datos);
  }
  fs.writeFileSync(path.join(tmp, 'manifiesto.json'), bytes);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  return { nueva: m.version, mensaje: 'descargada la versión ' + m.version };
}

export function aplicar(raiz, anterior, nueva) {
  const escribir = (n, v) => { const f = path.join(raiz, n); fs.writeFileSync(f + '.tmp', v); fs.renameSync(f + '.tmp', f); };
  let manifiesto = {};
  try { manifiesto = JSON.parse(fs.readFileSync(path.join(raiz, 'versiones', nueva, 'manifiesto.json'), 'utf8')); } catch {}
  subirMaximo(raiz, numeroMaximo(raiz, nueva));
  escribir('anterior.txt', anterior);
  escribir('actual.txt', nueva);
  const dir = path.join(raiz, 'versiones');
  for (const v of fs.readdirSync(dir)) if (v !== anterior && v !== nueva) fs.rmSync(path.join(dir, v), { recursive: true, force: true });
  let repositorio = null;
  try { if (manifiesto.repositorio && base(manifiesto.repositorio)) repositorio = String(manifiesto.repositorio); } catch {}
  return { repositorio };
}
