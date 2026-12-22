import { hkdfSync, randomBytes, createCipheriv, createDecipheriv, createPublicKey, sign, verify } from 'node:crypto';

export const URLS_AVISO = ['https://api.github.com/repos/tapicode/visor3d-remoto/contents/aviso.json?ref=aviso', 'https://raw.githubusercontent.com/tapicode/visor3d-remoto/aviso/aviso.json'];
export const VIDA_AVISO = 7 * 24 * 3600 * 1000;
const derivar = (base, uso) => Buffer.from(hkdfSync('sha256', Buffer.from(base), Buffer.from('arkitektemos-aviso-v1'), Buffer.from(uso), 32));
export const marcaAviso = (base) => derivar(base, 'identificador').toString('hex').slice(0, 24);
const autenticados = (sujeto, numero) => Buffer.from(['arkitektemos', 'direccion', sujeto, numero].join('\n'));
export const esLocalDePrueba = (u) => /^http:\/\/127\.0\.0\.1:\d+(\/[\w./?=-]*)?$/.test(u);
export const direccionDeAviso = (d, prueba) => typeof d === 'string' && (/^https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com$/.test(d) || (!!prueba && /^http:\/\/127\.0\.0\.1:\d+$/.test(d)));

export function armarAviso(privada, { numero, emitido, direccion, destinatarios }) {
  const entradas = destinatarios.map(({ sujeto, base }) => {
    const n = randomBytes(12), c = createCipheriv('aes-256-gcm', derivar(base, 'cifrado'), n);
    c.setAAD(autenticados(sujeto, numero));
    const x = Buffer.concat([c.update(direccion, 'utf8'), c.final()]);
    return { i: marcaAviso(base), n: n.toString('base64'), c: x.toString('base64'), t: c.getAuthTag().toString('base64') };
  });
  const datos = JSON.stringify({ proposito: 'direccion', numero, emitido, vence: emitido + VIDA_AVISO, entradas });
  return JSON.stringify({ datos, firma: sign(null, Buffer.from(datos), privada).toString('base64') });
}

export function leerAviso(texto, { publica, sujeto, base, minimo = 0, ahora = Date.now(), prueba = false }) {
  const s = JSON.parse(texto);
  if (typeof s.datos !== 'string' || !verify(null, Buffer.from(s.datos), createPublicKey(publica), Buffer.from(String(s.firma), 'base64'))) throw new Error('aviso sin firma válida');
  const d = JSON.parse(s.datos);
  if (d.proposito !== 'direccion' || !Number.isInteger(d.numero)) throw new Error('aviso no reconocido');
  if (d.numero < minimo) throw new Error('aviso antiguo');
  if (!(ahora < d.vence)) throw new Error('aviso vencido');
  const e = (d.entradas || []).find((x) => x.i === marcaAviso(base));
  if (!e) return null;
  const c = createDecipheriv('aes-256-gcm', derivar(base, 'cifrado'), Buffer.from(e.n, 'base64'), { authTagLength: 16 });
  c.setAAD(autenticados(sujeto, d.numero));
  c.setAuthTag(Buffer.from(e.t, 'base64'));
  const direccion = Buffer.concat([c.update(Buffer.from(e.c, 'base64')), c.final()]).toString('utf8');
  if (!direccionDeAviso(direccion, prueba)) throw new Error('el aviso trae una dirección no permitida');
  return { direccion, numero: d.numero };
}
