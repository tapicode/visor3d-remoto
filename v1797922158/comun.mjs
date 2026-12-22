import { createHmac, createHash, createECDH, randomBytes, timingSafeEqual } from 'node:crypto';

export const VERSION = '1.0.0';
export const NOMBRE = 'Arkitektemos';
export const CARPETA_MARCA = '.' + NOMBRE.toLowerCase();
export const TROZO = 512 * 1024;
export const sha = (b) => createHash('sha256').update(b).digest('hex');
export const firmar = (clave, partes) => createHmac('sha256', clave).update(partes.join('\n')).digest('hex');

export function iguales(a, b) {
  const x = createHash('sha256').update(String(a || '')).digest();
  const y = createHash('sha256').update(String(b || '')).digest();
  return timingSafeEqual(x, y);
}

export const puertoPermitido = (p) => p === 5300 || (p >= 5400 && p <= 5499);

export function rutaSegura(ruta) {
  if (typeof ruta !== 'string' || !ruta.startsWith('/') || ruta.startsWith('//') || ruta.length > 4000) return false;
  if (/[\u0000-\u0020\u007f\\#]/.test(ruta)) return false;
  let p = ruta.split('?')[0];
  try { p = decodeURIComponent(p); } catch { return false; }
  return !p.includes('\\') && !p.includes('\u0000') && !p.split('/').includes('..');
}

export const PUERTOS_VISTA = [5300, 5201];
export function rutaBloqueada(ruta) {
  let p = String(ruta).split('?')[0];
  try { p = decodeURIComponent(p); } catch { return true; }
  p = p.replace(/\/{2,}/g, '/').toLowerCase();
  return /^\/(__recargar|__admin|__chat\/sesion|api\/chat\/sesion)/.test(p);
}
export function envioPermitido(puerto, ruta) {
  const p = String(ruta).split('?')[0];
  if (!rutaSegura(ruta) || rutaBloqueada(ruta) || /%|\/\//.test(p)) return false;
  return puerto === 5300 ? p === '/__chat' || p === '/__chat/audio' || p.startsWith('/__excel/') : puerto === 5201 && p.startsWith('/api/');
}

export function urlPermitida(u) {
  const m = /^http:\/\/127\.0\.0\.1:(\d{2,5})(\/.*)?$/.exec(String(u || ''));
  if (!m) return null;
  const puerto = Number(m[1]), ruta = m[2] || '/';
  if (!puertoPermitido(puerto) || !rutaSegura(ruta.split('#')[0])) return null;
  return { puerto, ruta };
}

export const nombreArchivo = (n) => typeof n === 'string' && n.length > 0 && n.length <= 120 && !/[<>:"/\\|?*\u0000-\u001f]/.test(n) && !n.includes('..') && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) && !/[. ]$/.test(n);

export const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const normalizarCodigo = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[^ABCDEFGHJKLMNPQRSTUVWXYZ23456789]/g, '');
export const macCodigo = (codigo, partes) => createHmac('sha256', 'visor3d-emparejar:' + codigo).update(partes.join('\n')).digest('hex');

export function direccionValida(d) {
  const t = String(d || '').trim().replace(/\/+$/, '');
  try { const u = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t); const segura = u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'); return segura && u.hostname && !u.username && !u.password && !u.search && !u.hash ? u.href.replace(/\/+$/, '') : null; } catch { return null; }
}

export async function emparejar(direccion, codigoEscrito, nombre, id, recibirAviso) {
  const invitacion = typeof codigoEscrito === 'object' ? codigoEscrito : null;
  const codigo = invitacion ? 'inv:' + invitacion.secreto : normalizarCodigo(codigoEscrito);
  if (!invitacion && codigo.length !== 16) throw new Error('el código tiene 16 caracteres; revisa que esté completo');
  const ecdh = createECDH('prime256v1');
  if (invitacion?.privada) ecdh.setPrivateKey(invitacion.privada, 'hex');
  else ecdh.generateKeys();
  const pub = ecdh.getPublicKey('hex'), n = randomBytes(16).toString('hex');
  const cuerpo = JSON.stringify({ id, nombre, pub, n, mac: macCodigo(codigo, ['C', id, pub, n, nombre]), ...(invitacion && { inv: invitacion.id }) });
  let r;
  try { r = await fetch(direccion + '/v1/emparejar', { method: 'POST', body: cuerpo, redirect: 'error', signal: AbortSignal.timeout(30000) }); }
  catch { throw new Error('no pude conectar con ' + direccion); }
  const d = await r.json().catch(() => ({}));
  if (r.status !== 200) throw Object.assign(new Error(d.error || 'la central respondió HTTP ' + r.status), { estado: r.status });
  if (!iguales(d.mac, macCodigo(codigo, ['S', d.pub, pub, n]))) throw new Error('la respuesta no viene de tu central');
  if (d.aviso && iguales(d.mac_aviso, macCodigo(codigo, ['A', JSON.stringify(d.aviso), n]))) recibirAviso?.(d.aviso);
  return macCodigo(codigo, ['K', ecdh.computeSecret(d.pub, 'hex', 'hex'), pub, d.pub]);
}
