import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { abrirNavegador, buscarNavegador, navegadores, matar } from './navegador.mjs';
import { Visible } from './visible.mjs';
import { Scripts } from './scripts.mjs';
import { abrirPanel } from './panel.mjs';
import { prepararActualizacion, aplicar, numeroMaximo } from './actualiza.mjs';
import { leerAviso, esLocalDePrueba, URLS_AVISO } from './aviso.mjs';
import { randomBytes, createECDH } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { TROZO, sha, firmar, iguales, rutaSegura, urlPermitida, nombreArchivo, direccionValida, emparejar, PUERTOS_VISTA, rutaBloqueada, envioPermitido, NOMBRE } from './comun.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = process.env.V3D_RAIZ || AQUI;
const VERSION = process.env.V3D_VERSION || 'desarrollo';
const CONFIG = path.join(RAIZ, 'equipo.json');
const PERFILES = path.join(RAIZ, 'perfiles');
const CACHE = path.join(RAIZ, 'cache');
const DATOS_CENTRAL = process.env.V3D_DATOS || path.join(os.homedir(), '.arkitektemos');
const responde = (p) => new Promise((ok) => { const c = net.connect(p, '127.0.0.1', () => { c.destroy(); ok(true); }); c.on('error', () => ok(false)); });
const DESPLAZA = process.env.V3D_PRUEBA_DESPLAZA !== undefined ? Number(process.env.V3D_PRUEBA_DESPLAZA) : fs.existsSync(path.join(DATOS_CENTRAL, 'clave-local')) || (await Promise.all(PUERTOS_VISTA.map(responde))).some(Boolean) ? 10000 : 0;
const TUBO = '\\\\.\\pipe\\' + NOMBRE.toLowerCase() + '-' + sha(RAIZ.toLowerCase()).slice(0, 12);

const hora = () => new Date().toLocaleTimeString('es-CO', { hour12: false });
const decir = (t) => console.log(`[${hora()}] ${t}`);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const config = () => { let c = {}; try { c = JSON.parse(fs.readFileSync(CONFIG, 'utf8').replace(/^\uFEFF/, '')); } catch {} return { repositorio: 'tapicode/visor3d-remoto', ...c }; };
const guardarConfig = (c) => { fs.writeFileSync(CONFIG + '.tmp', JSON.stringify({ ...config(), ...c }, null, 2)); fs.renameSync(CONFIG + '.tmp', CONFIG); };

let scripts = null, panel = null;
function salir(codigo = 0) {
  scripts?.detenerTodo();
  panel?.cerrar();
  for (const p of navegadores) matar(p);
  process.exit(codigo);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, () => salir(0));

fs.mkdirSync(PERFILES, { recursive: true });
fs.mkdirSync(CACHE, { recursive: true });
await new Promise((ok) => {
  const s = net.createServer((c) => { c.on('error', () => {}); c.on('data', (d) => { const t = String(d); if (t.includes('salir')) { c.end('ok'); decir('Cierre pedido por el desinstalador.'); setTimeout(() => salir(0), 100); } else if (t.includes('panel')) { c.end('ok'); panel?.mostrar(); } }); });
  s.on('error', () => {
    decir('El programa ya está abierto. Te muestro su ventana.');
    const c = net.connect(TUBO, () => c.write('panel'));
    c.on('error', () => {});
    setTimeout(() => process.exit(3), 1500);
  });
  s.listen(TUBO, ok);
});

function limpiarRestos() {
  spawnSync(POWERSHELL, ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' or Name=\'msedge.exe\'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:V3D_PERFILES) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'], { windowsHide: true, env: { ...process.env, V3D_PERFILES: PERFILES } });
}

const idArchivo = path.join(RAIZ, 'id.txt');
if (!fs.existsSync(idArchivo)) fs.writeFileSync(idArchivo, randomBytes(8).toString('hex'));
const ID = fs.readFileSync(idArchivo, 'utf8').trim();
const INFO = { nombre: os.hostname(), pc: process.env.V3D_PRUEBA_PC || os.hostname(), version: VERSION, gpu: '', software: false, cupos: 1 };
let arranqueCentral = '', desfase = 0, indice = 0, enLinea = null, sana = false;

function marcar(si, detalle) {
  if (si === enLinea) return;
  enLinea = si;
  if (si) setImmediate(precargar);
  else perdidas = 0;
  decir(si ? 'CONECTADO a la central ' + detalle + '. Esperando trabajos.' : 'Buscando la central… (' + detalle + ')');
}

let ultimoAviso = 0, ultimaApi = 0, perdidas = 0;
async function buscarDireccion() {
  if (Date.now() - ultimoAviso < Number(process.env.V3D_PRUEBA_CADA || 5000)) return;
  ultimoAviso = Date.now();
  const c = config(), inv = leerInvitacion();
  const fuentes = [];
  if (inv?.aviso?.clave) fuentes.push({ aviso: inv.aviso, sujeto: inv.id, base: 'inv:' + inv.secreto });
  if (c.clave && c.aviso?.clave) fuentes.push({ aviso: c.aviso, sujeto: ID, base: 'clave:' + c.clave });
  if (!fuentes.length) return;
  const archivoNumero = path.join(RAIZ, 'aviso-numero');
  let minimo = 0;
  try { minimo = Number(fs.readFileSync(archivoNumero, 'utf8')) || 0; } catch {}
  for (const url of [...new Set(fuentes.flatMap((f) => [].concat(f.aviso.urls || [])))]) {
    const prueba = url === process.env.V3D_PRUEBA_AVISO && esLocalDePrueba(url);
    if (!prueba && !URLS_AVISO.includes(url)) continue;
    const api = url.startsWith('https://api.github.com/');
    if (api && Date.now() - ultimaApi < (perdidas < 4 ? 15000 : 90000)) continue;
    if (api) { ultimaApi = Date.now(); perdidas++; }
    try {
      const r = await fetch(api || prueba ? url : url + '?t=' + Date.now(), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000), headers: { accept: 'application/vnd.github.raw+json', 'user-agent': 'arkitektemos' } });
      if (r.status !== 200) continue;
      const texto = await r.text();
      if (texto.length > 100000) continue;
      let x = null, fallo = null;
      for (const f of fuentes) {
        try { x ||= leerAviso(texto, { publica: f.aviso.clave, sujeto: f.sujeto, base: f.base, minimo, prueba }); } catch (e) { fallo = e; }
      }
      if (!x && fallo) throw fallo;
      if (!x) continue;
      fs.writeFileSync(archivoNumero, String(x.numero));
      const previas = [].concat(config().direcciones || []);
      if (previas[0] !== x.direccion) {
        guardarConfig({ direcciones: [...new Set([x.direccion, ...previas])].slice(0, 2) });
        indice = 0;
        decir('La central cambió de dirección; la tomé del aviso.');
        return;
      }
    } catch (e) { decir('Aviso de dirección descartado: ' + e.message); }
  }
}

const CANJE = path.join(RAIZ, 'canje.json');
function llaveCanje(inv) {
  try { const c = JSON.parse(fs.readFileSync(CANJE, 'utf8')); if (c.inv === inv.id) return c.privada; } catch {}
  const e = createECDH('prime256v1');
  e.generateKeys();
  const privada = e.getPrivateKey('hex');
  fs.writeFileSync(CANJE, JSON.stringify({ inv: inv.id, privada }));
  return privada;
}
function olvidarInvitacion() {
  fs.rmSync(INVITACION, { force: true });
  fs.rmSync(CANJE, { force: true });
}

async function enlazar() {
  while (true) {
    const inv = leerInvitacion();
    if (!inv) return;
    if (Date.now() > inv.vence) { olvidarInvitacion(); enlace = 'La invitación venció: pide un instalador nuevo.'; decir(enlace); return; }
    await buscarDireccion();
    const directas = [...new Set([...[].concat(config().direcciones || []), inv.direccion].map(direccionValida).filter(Boolean))];
    for (const d of directas) {
      try {
        let aviso = inv.aviso;
        const clave = await emparejar(d, { id: inv.id, secreto: inv.secreto, privada: llaveCanje(inv) }, INFO.nombre, ID, (a) => { aviso = a; });
        guardarConfig({ clave, aviso, direcciones: [d] });
        olvidarInvitacion();
        indice = 0;
        enlace = '';
        decir('Enlazado con el computador principal.');
        return;
      } catch (e) {
        if (e.estado === 401 || e.estado === 409) { olvidarInvitacion(); enlace = 'No se pudo enlazar: ' + e.message + (config().clave ? '. Conservo la conexión anterior.' : '. Pide un instalador nuevo.'); decir(enlace); return; }
        enlace = 'Esperando al computador principal…';
      }
    }
    await dormir(Number(process.env.V3D_PRUEBA_CADA || 10000));
  }
}

async function pedir(metodo, ruta, cuerpo = Buffer.alloc(0), plazo = 30000, senal) {
  const c = config();
  const dirs = [].concat(c.direcciones || []).map(direccionValida).filter(Boolean);
  if (!dirs.length) throw new Error('falta la dirección de la central: escríbela en la ventana del programa');
  if (!c.clave) throw new Error('este equipo no está emparejado: escribe un código en la ventana del programa');
  const clave = Buffer.from(c.clave, 'hex');
  const base = dirs[indice % dirs.length];
  for (let intento = 0; intento < 3; intento++) {
    const ts = String(Date.now() + desfase), n = randomBytes(16).toString('hex'), h = sha(cuerpo);
    let r, datos;
    try {
      r = await fetch(base + ruta, { method: metodo, body: metodo === 'POST' ? cuerpo : undefined, redirect: 'error', signal: senal ? AbortSignal.any([senal, AbortSignal.timeout(plazo)]) : AbortSignal.timeout(plazo), headers: { 'x-v-id': ID, 'x-v-ts': ts, 'x-v-n': n, 'x-v-h': h, 'x-v-a': arranqueCentral, 'x-v-f': firmar(clave, ['P', metodo, ruta, ts, n, h, ID, arranqueCentral]) } });
      datos = Buffer.from(await r.arrayBuffer());
    } catch {
      if (!senal?.aborted) indice++;
      throw new Error('sin conexión con ' + base);
    }
    const m = r.headers.get('x-v-m'), f = r.headers.get('x-v-f');
    if (!m || !iguales(f, firmar(clave, ['R', n, r.status, m, sha(datos)]))) {
      indice++;
      throw new Error(r.status === 401 || r.status === 429 ? 'la central no reconoce este equipo: pide otro código y escríbelo en la ventana del programa' : 'respuesta sin firma válida de ' + base + ' (HTTP ' + r.status + ')');
    }
    const meta = JSON.parse(Buffer.from(m, 'base64url'));
    if (r.status === 409) { const d = JSON.parse(datos); desfase = d.ahora - Date.now(); arranqueCentral = String(d.arranque); continue; }
    marcar(true, base);
    return { estado: r.status, meta, datos, json: () => JSON.parse(datos) };
  }
  throw new Error('no pude sincronizar con la central');
}
const enviar = (ruta, obj, plazo, senal) => pedir('POST', ruta, Buffer.from(JSON.stringify(obj)), plazo, senal);

async function insistir(fn, senal, veces = 9) {
  let ms = 500;
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (senal?.aborted || i >= veces || e.definitivo) throw e;
      await dormir(ms);
      ms = Math.min(ms * 2, 15000);
    }
  }
}
const definitivo = (m) => Object.assign(new Error(m), { definitivo: true });

const clavePuerto = (puerto, ruta) => sha(puerto + ' ' + ruta);
const indiceCache = new Map();
{
  let peso = 0;
  for (const f of fs.readdirSync(CACHE)) peso += fs.statSync(path.join(CACHE, f)).size;
  if (peso > 1024 ** 3) for (const f of fs.readdirSync(CACHE)) fs.rmSync(path.join(CACHE, f), { force: true });
  for (const f of fs.readdirSync(CACHE).filter((x) => x.endsWith('.json'))) {
    try { const d = JSON.parse(fs.readFileSync(path.join(CACHE, f), 'utf8')); indiceCache.set(clavePuerto(d.puerto, d.ruta), d); } catch {}
  }
}
function guardar(puerto, ruta, hash, cab, cuerpo) {
  const k = clavePuerto(puerto, ruta), d = { puerto, ruta, hash, cab };
  try { fs.writeFileSync(path.join(CACHE, k), cuerpo); fs.writeFileSync(path.join(CACHE, k + '.json'), JSON.stringify(d)); indiceCache.set(k, d); } catch {}
}
function deCache(puerto, ruta) {
  const k = clavePuerto(puerto, ruta), d = indiceCache.get(k);
  if (!d) return null;
  try { const cuerpo = fs.readFileSync(path.join(CACHE, k)); return sha(cuerpo) === d.hash ? { ...d, cuerpo } : null; } catch { return null; }
}
const revalidarSiempre = (cab) => /html|javascript|css|json/.test(cab['content-type'] || '');

async function traer(trabajo, metodo, ruta, rango) {
  const previo = metodo === 'GET' && !rango ? deCache(trabajo.puerto, ruta) : null;
  if (previo && trabajo.vigentes.has(ruta)) { trabajo.cache++; return { estado: 200, cab: previo.cab, cuerpo: previo.cuerpo }; }
  const base = new URLSearchParams({ t: trabajo.id, r: ruta, m: metodo });
  if (trabajo.id === 'vista') base.set('p', String(trabajo.puerto));
  if (rango) base.set('g', rango);
  if (previo) base.set('si', previo.hash);
  let meta, partes = [], hecho = 0;
  const trozo = async (desde) => {
    const q = new URLSearchParams(base);
    if (desde) { q.set('h', meta.llave); q.set('d', String(desde)); }
    const r = await insistir(async () => {
      const x = await pedir('GET', '/v1/archivo?' + q, undefined, 60000, trabajo.senal);
      if (x.estado !== 200) throw definitivo(x.json().error || 'archivo no disponible');
      return x;
    }, trabajo.senal);
    trabajo.bytes += r.datos.length;
    return r;
  };
  do {
    const r = await trozo(hecho);
    if (meta && r.meta.hash !== meta.llave && r.meta.llave !== meta.llave) { meta = null; partes = []; hecho = 0; continue; }
    if (!meta) meta = r.meta;
    partes.push(r.datos);
    hecho += r.datos.length;
    if (hecho === TROZO && meta.total > 2 * TROZO) {
      const resto = [];
      for (let d = TROZO; d < meta.total; d += TROZO) resto.push(d);
      for (let i = 0; i < resto.length; i += 4) {
        for (const x of await Promise.all(resto.slice(i, i + 4).map(trozo))) {
          if (x.meta.hash !== meta.llave && x.meta.llave !== meta.llave) throw new Error('el archivo cambió mientras bajaba');
          partes.push(x.datos);
          hecho += x.datos.length;
        }
      }
    }
  } while (!meta || hecho < meta.total);
  if (meta.estado === 304 && previo) { trabajo.cache++; return { estado: 200, cab: meta.cab, cuerpo: previo.cuerpo }; }
  let cuerpo = Buffer.concat(partes);
  if (meta.enc === 'br') cuerpo = zlib.brotliDecompressSync(cuerpo);
  if (meta.enc === 'gzip') cuerpo = zlib.gunzipSync(cuerpo);
  if (meta.hash && sha(cuerpo) !== meta.hash) throw new Error('archivo dañado en el camino');
  if (meta.estado === 200 && metodo === 'GET' && !rango && !(trabajo.id === 'vista' && /json/.test(meta.cab['content-type'] || ''))) guardar(trabajo.puerto, ruta, meta.hash, meta.cab, cuerpo);
  return { estado: meta.estado, cab: meta.cab, cuerpo };
}

const TOKEN_VISTA = randomBytes(24).toString('hex');
let enviandoVista = 0, ocupadoHasta = 0;
const entradas = new Map();
const cortarRelevos = [];
const proxies = new Map();
const vistas = new Map();

const galleta = (req, nombre) => String(req.headers.cookie || '').split(';').map((x) => x.trim()).find((x) => x.startsWith(nombre + '='))?.split('=')[1];

function cabecerasVista(cab, local) {
  const c = { ...cab, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
  const marco = panel?.origen || "'none'";
  c['content-security-policy'] = cab['content-security-policy'] ? cab['content-security-policy'].replace(/frame-ancestors[^;]*/i, 'frame-ancestors ' + marco) : 'frame-ancestors ' + marco;
  return c;
}

function guionVista(puerto) {
  const nombre = JSON.stringify(config().persona || '').replace(/</g, '\\u003c');
  const claves = puerto === 5300 ? ['chat3d.nombre'] : ['taller.autor', 'taller_nombre'];
  const padre = JSON.stringify(panel?.origen || '');
  const escribiendo = `(()=>{let antes=false,vivas=[];const m=navigator.mediaDevices;if(m?.getUserMedia){const g=m.getUserMedia.bind(m);m.getUserMedia=async(c)=>{const s=await g(c);vivas.push(...s.getTracks());return s}}const ocupado=()=>{vivas=vivas.filter((t)=>t.readyState==='live');if(vivas.length)return true;for(const e of document.querySelectorAll('textarea'))if(e.value.trim()&&e.value!==e.defaultValue)return true;const a=document.activeElement;return !!a&&((a.tagName==='INPUT'&&/^(text|number|search)$/.test(a.type)&&a.value!==a.defaultValue)||(a.isContentEditable&&!!a.textContent.trim()))};setInterval(()=>{const o=ocupado();if(o||antes)window.parent.postMessage({tipo:'arki-ocupado',ocupado:o},${padre});antes=o},1000)})();`;
  const escena = puerto === 5300 ? `if(window!==parent&&location.pathname==='/'){const av=(l)=>parent.postMessage({tipo:'arki-escena',lista:l},${padre});av(false);const i=setInterval(()=>{if(window.__urbanismo){clearInterval(i);requestAnimationFrame(()=>requestAnimationFrame(()=>av(true)))}},300)}` : '';
  return escena + escribiendo + `try{const n=${nombre};if(n)for(const k of ${JSON.stringify(claves)})localStorage.setItem(k,n);${puerto === 5300 ? "sessionStorage.setItem('chat3d.abierto','1');" : ''}}catch{}`;
}

function relevo(puerto) {
  const clientes = new Set();
  cortarRelevos.push(() => { for (const c of clientes) c.destroy(); clientes.clear(); });
  let activo = false;
  async function sondear() {
    activo = true;
    let n = -1;
    while (clientes.size) {
      try {
        const r = await pedir('GET', `/v1/eventos?p=${puerto}&d=${n}`, undefined, 40000);
        if (r.estado !== 200) { await dormir(5000); continue; }
        const d = r.json();
        n = d.n;
        for (const b of d.eventos) for (const c of clientes) c.write(b + '\n\n');
      } catch { await dormir(3000); }
    }
    activo = false;
  }
  return (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(': ok\n\n');
    clientes.add(res);
    const latir = setInterval(() => res.write(':\n\n'), 20000);
    res.on('close', () => { clearInterval(latir); clientes.delete(res); });
    if (!activo) sondear();
  };
}

const bajando = new Map();
let ultimaPrecarga = 0;
function precargar() {
  if (pausado || Date.now() - ultimaPrecarga < 600000 || !vistas.size) return;
  ultimaPrecarga = Date.now();
  for (const p of vistas.values()) if (!p.adelanto || Date.now() > p.adelanto.vence) adelantar(p);
}
function adelantar(p) {
  const mapa = new Map(), turnos = [];
  const t = { id: 'vista', puerto: p.puerto, senal: new AbortController().signal, vigentes: new Set(), bytes: 0, cache: 0 };
  const lista = (async () => {
    const r = await pedir('GET', '/v1/lista?p=' + p.puerto, undefined, 20000);
    if (r.estado !== 200) return;
    for (const [ruta, hash] of r.json().archivos || []) {
      if (!rutaSegura(ruta) || rutaBloqueada(ruta)) continue;
      const previo = deCache(p.puerto, ruta);
      if (previo?.hash === hash) { mapa.set(ruta, async () => ({ estado: 200, cab: previo.cab, cuerpo: previo.cuerpo })); continue; }
      let pedido = null;
      const uno = () => {
        if (pedido) return pedido;
        const clave = p.puerto + ' ' + ruta + ' ' + hash;
        if (!bajando.has(clave)) bajando.set(clave, traer(t, 'GET', ruta, '').catch(() => null).finally(() => { bajando.delete(clave); p.megas += t.bytes / 1e6; t.bytes = 0; }));
        return (pedido = bajando.get(clave));
      };
      mapa.set(ruta, uno);
      turnos.push(uno);
    }
    let i = 0;
    for (let k = 0; k < 10; k++) (async () => { while (i < turnos.length && !pausado) await turnos[i++](); })();
  })().catch(() => {});
  return { mapa, lista, vence: Date.now() + 120000 };
}
async function adelantado(p, ruta) {
  const a = p.adelanto;
  if (!a || Date.now() > a.vence) return null;
  await a.lista;
  const f = a.mapa.get(ruta);
  if (!f) return null;
  a.mapa.delete(ruta);
  return f();
}

async function atenderVista(p, req, res) {
  const { local, puerto } = p;
  const fin = (estado, cab, cuerpo = Buffer.alloc(0)) => { res.writeHead(estado, { ...cab, 'content-length': cuerpo.length }); res.end(cuerpo); };
  if (rutaBloqueada(req.url)) return fin(403, {});
  if (pausado) return fin(503, {});
  if (req.url.split('?')[0] === '/__vivo' && req.method === 'GET') return p.relevo(req, res);
  if (req.method === 'POST') {
    if (req.headers.origin !== 'http://127.0.0.1:' + local || !envioPermitido(puerto, req.url)) return fin(403, {});
    const partes = [];
    let n = 0;
    for await (const c of req) { n += c.length; if (n > 21 * 1024 * 1024) return fin(413, {}); partes.push(c); }
    if (pausado) return fin(503, {});
    const q = new URLSearchParams({ p: String(puerto), r: req.url, ct: req.headers['content-type'] || '', n: req.headers['x-nombre-archivo'] || '', x: req.headers['x-puente'] === '1' ? '1' : '0', o: '1' });
    enviandoVista++;
    let r;
    try { r = await pedir('POST', '/v1/vista?' + q, Buffer.concat(partes), 180000); } finally { enviandoVista--; }
    if (r.estado !== 200) return fin(r.estado, {});
    const cab = { ...r.meta.cab, 'cache-control': 'no-store' };
    delete cab['content-length'];
    return fin(r.meta.estado, cabecerasVista(cab, local), r.datos);
  }
  if (req.url === '/__arki.js' && req.method === 'GET') return fin(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }, Buffer.from(guionVista(puerto)));
  const t = { id: 'vista', puerto, senal: new AbortController().signal, vigentes: new Set(), bytes: 0, cache: 0 };
  const documento = req.method === 'GET' && /^(iframe|document)$/.test(req.headers['sec-fetch-dest'] || '');
  if (documento) { p.fallo = false; p.adelanto = adelantar(p); }
  let a;
  try {
    a = (req.method === 'GET' && !req.headers.range && !documento && await adelantado(p, req.url)) || await traer(t, req.method, req.url, req.headers.range || '');
  } catch (e) {
    if (documento) p.fallo = true;
    throw e;
  }
  if (documento && a.estado >= 400) p.fallo = true;
  const cab = cabecerasVista({ ...a.cab, 'cache-control': 'no-cache' }, local);
  delete cab['content-length'];
  p.megas += t.bytes / 1e6;
  if (req.method === 'GET' && a.estado === 200 && /^text\/html/i.test(a.cab['content-type'] || '') && req.headers['sec-fetch-dest'] === 'iframe') {
    const html = a.cuerpo.toString('utf8'), etiqueta = '<script src="/__arki.js"></script>';
    a.cuerpo = Buffer.from(/<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + etiqueta) : etiqueta + html);
  }
  res.writeHead(a.estado, req.method === 'HEAD' ? cab : { ...cab, 'content-length': a.cuerpo.length });
  res.end(req.method === 'HEAD' ? undefined : a.cuerpo);
}

async function servidorProxy(puerto) {
  const local = puerto + DESPLAZA;
  let p = proxies.get(local);
  if (p) return p;
  p = { local, puerto, permisos: new Set(), trabajos: new Set(), vista: false, megas: 0, relevo: PUERTOS_VISTA.includes(puerto) ? relevo(puerto) : null };
  p.servidor = http.createServer(async (req, res) => {
    const negar = () => { res.writeHead(403, { 'Content-Length': 0 }); res.end(); };
    if (req.headers.host !== '127.0.0.1:' + local || !rutaSegura(req.url)) return negar();
    const marcaPestana = String(req.headers['x-v3d-pestana'] || '');
    try {
      const propio = 'http://127.0.0.1:' + local;
      const sitio = req.headers['sec-fetch-site'];
      const marco = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'iframe';
      if (sitio === 'cross-site' || (sitio === 'same-site' && !(p.vista && marco))) return negar();
      if (req.headers.origin !== undefined && req.headers.origin !== propio) return negar();
      if (req.method === 'POST' && req.headers.origin !== propio) return negar();
      if (p.vista) {
        const u = new URL(req.url, 'http://x');
        if (u.pathname === '/__entrar' && req.method === 'GET') {
          const a = u.searchParams.get('a') || '/', k = u.searchParams.get('k') || '';
          const vence = entradas.get(k);
          entradas.delete(k);
          if (!vence || vence < Date.now() || !rutaSegura(a) || pausado) return negar();
          res.writeHead(302, { Location: a, 'Set-Cookie': `v3d${local}=${TOKEN_VISTA}; HttpOnly; SameSite=Strict; Path=/`, 'Cache-Control': 'no-store' });
          return res.end();
        }
        const g = galleta(req, 'v3d' + local);
        if (((g && iguales(g, TOKEN_VISTA)) || (marcaPestana && [...p.permisos].some((x) => iguales(marcaPestana, x)))) && ['GET', 'HEAD', 'POST'].includes(req.method)) return await atenderVista(p, req, res);
      }
      if (!['GET', 'HEAD'].includes(req.method) || rutaBloqueada(req.url)) return negar();
      const gj = galleta(req, 'v3dj' + local);
      const t = gj && [...p.trabajos].find((x) => !x.senal.aborted && iguales(gj, x.llave));
      if (!t) return negar();
      if (req.url.split('?')[0] === '/__vivo') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.write(':\n\n'); return; }
      try {
        const a = await traer(t, req.method, req.url, req.headers.range || '');
        const cab = { ...a.cab, 'cache-control': 'no-cache' };
        if (req.method !== 'HEAD') cab['content-length'] = a.cuerpo.length;
        res.writeHead(a.estado, cab);
        res.end(req.method === 'HEAD' ? undefined : a.cuerpo);
      } catch (e) {
        if (!t.senal.aborted) t.falloArchivo = 'no pude traer ' + req.url.slice(0, 120) + ': ' + e.message;
        res.destroy();
      }
    } catch (e) {
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('No pude traerlo desde la central: ' + e.message); } else res.destroy();
    }
  });
  await new Promise((ok, mal) => { p.servidor.once('error', () => mal(new Error('el puerto ' + local + ' está ocupado en este equipo'))); p.servidor.listen(local, '127.0.0.1', ok); });
  proxies.set(local, p);
  return p;
}
let turnoProxy = Promise.resolve();
const conProxy = (puerto) => { const t = turnoProxy.then(() => servidorProxy(puerto)); turnoProxy = t.catch(() => {}); return t; };

async function abrirProxy(trabajo) {
  const p = await conProxy(trabajo.puerto);
  p.trabajos.add(trabajo);
  return () => {
    p.trabajos.delete(trabajo);
    if (p.trabajos.size || p.vista) return;
    proxies.delete(p.local);
    p.servidor.close();
    p.servidor.closeAllConnections();
  };
}

async function abrirVistas() {
  for (const puerto of PUERTOS_VISTA) {
    try {
      const p = await conProxy(puerto);
      p.vista = true;
      vistas.set(puerto, p);
    } catch (e) { decir('No puedo abrir la vista: ' + e.message); }
  }
}
function entradaVista(puerto, ruta) {
  if (!vistas.has(puerto) || pausado) return null;
  const k = randomBytes(24).toString('hex');
  for (const [x, v] of entradas) if (v < Date.now()) entradas.delete(x);
  entradas.set(k, Date.now() + 30000);
  return `http://127.0.0.1:${puerto + DESPLAZA}/__entrar?k=${k}&a=${encodeURIComponent(ruta)}`;
}

function permisoPestana(url) {
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)([/?#].*)?$/i.exec(url);
  if (!m) return null;
  let puerto = Number(m[1]);
  if (PUERTOS_VISTA.includes(puerto - DESPLAZA)) puerto -= DESPLAZA;
  const p = PUERTOS_VISTA.includes(puerto) && vistas.get(puerto);
  if (!p) return null;
  if (pausado) throw new Error('detenido desde la ventana del equipo');
  const ruta = !m[2] ? '/' : m[2].startsWith('/') ? m[2] : '/' + m[2];
  if (!rutaSegura(ruta.split('#')[0]) || rutaBloqueada(ruta)) throw new Error('no pude abrir: HTTP 403 (ruta no permitida)');
  const origen = 'http://127.0.0.1:' + p.local, clave = randomBytes(24).toString('hex');
  p.permisos.add(clave);
  return { origen, url: origen + ruta, clave, anular: () => p.permisos.delete(clave) };
}

async function detectarGrafica() {
  const n = await abrirNavegador(PERFILES, 'deteccion');
  try {
    INFO.gpu = await n.evaluar('(()=>{const g=document.createElement("canvas").getContext("webgl2");if(!g)return "sin WebGL";const d=g.getExtension("WEBGL_debug_renderer_info");return g.getParameter(d?d.UNMASKED_RENDERER_WEBGL:g.RENDERER)})()', 30000);
    INFO.software = /swiftshader|basic render|llvmpipe|software|sin webgl/i.test(INFO.gpu);
  } finally { await n.cerrar(); }
}

async function ejecutar(trabajo, d) {
  const destino = urlPermitida(d.url);
  if (!destino) throw new Error('la central pidió una dirección no permitida');
  trabajo.puerto = destino.puerto;
  const cerrarProxy = await abrirProxy(trabajo);
  const errores = [];
  let nav;
  const abortar = () => nav?.cerrar();
  try {
    const lista = [...indiceCache.values()].filter((x) => x.puerto === trabajo.puerto && !revalidarSiempre(x.cab)).map((x) => [x.ruta, x.hash]);
    if (lista.length) {
      const r = await insistir(() => enviar('/v1/validar', { t: trabajo.id, lista }, 90000, trabajo.senal), trabajo.senal);
      if (r.estado === 200) trabajo.vigentes = new Set(r.json().iguales);
    }
    nav = await abrirNavegador(PERFILES, d.perfil.replace(/[^\p{L}\p{N}_-]/gu, '_') || 'comun', { errores });
    trabajo.senal.addEventListener('abort', abortar);
    const limite = d.limite * 1000;
    const origen = 'http://127.0.0.1:' + (trabajo.puerto + DESPLAZA);
    let ajena = null;
    nav.eventos.set('Page.frameNavigated', (x) => { if (!x.frame.parentId && !x.frame.url.startsWith(origen + '/')) { ajena = x.frame.url.slice(0, 120); nav.cerrar(); } });
    trabajo.senal.throwIfAborted();
    await nav.cdp('Network.setCookie', { url: origen + '/', name: 'v3dj' + (trabajo.puerto + DESPLAZA), value: trabajo.llave, httpOnly: true, sameSite: 'Strict' });
    await nav.cdp('Page.enable');
    await nav.cdp('Runtime.enable');
    await nav.cdp('Log.enable');
    await nav.cdp('Emulation.setDeviceMetricsOverride', { width: d.ancho, height: d.alto, deviceScaleFactor: 1, mobile: false });
    const t0 = Date.now();
    let relojDom;
    const dom = new Promise((ok, mal) => {
      nav.eventos.set('Page.domContentEventFired', ok);
      relojDom = setTimeout(() => mal(new Error('Timeout al cargar la página')), limite);
    });
    dom.catch(() => {});
    const ida = await nav.cdp('Page.navigate', { url: origen + destino.ruta }, limite);
    if (ida.errorText) throw new Error('no pude abrir la página: ' + ida.errorText);
    await dom;
    clearTimeout(relojDom);
    for (let listo = false; !listo; ) {
      if (trabajo.falloArchivo) throw new Error(trabajo.falloArchivo);
      if (ajena) throw new Error('la página intentó salir a ' + ajena);
      const queda = limite - (Date.now() - t0);
      if (queda <= 0) throw new Error(`Timeout ${limite}ms esperando ${d.listo}`);
      try { listo = await nav.evaluar(d.listo, queda, '!!v'); } catch (e) { if (/se cerró|Timeout/.test(e.message)) throw e; }
      if (!listo) await dormir(100);
    }
    await dormir(d.reposo * 1000);
    const r = { carga_s: Math.round((Date.now() - t0) / 100) / 10, pasos: [], errores };
    const capturas = [];
    for (const s of d.pasos) {
      if (trabajo.senal.aborted) throw new Error('cancelado');
      decir('  paso: ' + s.nombre);
      const t = Date.now(), x = { nombre: s.nombre };
      try {
        if (s.js) x.valor = await nav.evaluar(s.js, limite);
        if (s.espera) await dormir(s.espera * 1000);
        if (s.captura) {
          if (!nombreArchivo(s.nombre)) throw new Error('nombre de captura no permitido');
          const c = await nav.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 90 }, limite);
          capturas.push([s.nombre, Buffer.from(c.data, 'base64')]);
          ultimaCaptura = { datos: capturas.at(-1)[1], fecha: Date.now(), nombre: s.nombre };
        }
      } catch (e) { x.error = String(e.message).slice(0, 400); }
      x.s = Math.round((Date.now() - t) / 100) / 10;
      r.pasos.push(x);
    }
    if (ajena) throw new Error('la página intentó salir a ' + ajena);
    if (trabajo.falloArchivo) throw new Error(trabajo.falloArchivo);
    await nav.cerrar();
    for (const [nombre, datos] of capturas) await subir(trabajo, nombre, datos);
    return r;
  } finally {
    trabajo.senal.removeEventListener('abort', abortar);
    await nav?.cerrar();
    cerrarProxy();
  }
}

async function subir(trabajo, nombre, datos) {
  const paso = 256 * 1024;
  let desde = 0, vueltas = 0;
  while (true) {
    const q = new URLSearchParams({ t: trabajo.id, n: nombre, d: String(desde), total: String(datos.length) });
    const r = await insistir(() => pedir('POST', '/v1/captura?' + q, datos.subarray(desde, desde + paso), 60000, trabajo.senal), trabajo.senal);
    if (r.estado !== 200) throw new Error(r.json().error || 'la central no aceptó la captura');
    desde = r.json().hecho;
    if (desde >= datos.length) return;
    if (++vueltas > 1000) throw new Error('no pude subir la captura');
  }
}

const activos = new Map();
const DETENIDO = path.join(RAIZ, 'detenido');
const PERMITIDO = path.join(RAIZ, 'permitido');
const INVITACION = path.join(RAIZ, 'invitacion.json');
const SYS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const POWERSHELL = path.join(SYS, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
let ultimaCaptura = null, trabajoActual = '', pausado = fs.existsSync(DETENIDO), enlace = '';
const leerInvitacion = () => { try { return JSON.parse(fs.readFileSync(INVITACION, 'utf8')); } catch { return null; } };
async function correr(d) {
  const control = new AbortController();
  const trabajo = { id: d.id, llave: randomBytes(24).toString('hex'), senal: control.signal, control, vigentes: new Set(), bytes: 0, cache: 0 };
  activos.set(d.id, trabajo);
  const t = Date.now();
  trabajoActual = `${d.perfil} · ${d.url}`;
  decir(`TRABAJO: ${trabajoActual} · ${d.pasos.length} paso(s)`);
  let cuerpo;
  try {
    cuerpo = { t: d.id, resultado: await ejecutar(trabajo, d) };
  } catch (e) {
    cuerpo = { t: d.id, error: String(e.message).slice(0, 400) };
  }
  try {
    if (!control.signal.aborted) await insistir(() => enviar('/v1/fin', cuerpo, 60000, control.signal), control.signal);
    decir(control.signal.aborted ? 'Trabajo cancelado por la central.' : cuerpo.error ? 'Trabajo con error: ' + cuerpo.error : `Trabajo terminado en ${Math.round((Date.now() - t) / 1000)} s (${(trabajo.bytes / 1e6).toFixed(1)} MB descargados, ${trabajo.cache} desde caché).`);
  } catch (e) {
    decir('No pude entregar el resultado: ' + e.message);
  }
  activos.delete(d.id);
  if (!activos.size) trabajoActual = '';
}

async function latir() {
  while (true) {
    await dormir(5000);
    try {
      const r = await enviar('/v1/latido', { info: INFO, trabajos: [...activos.keys(), ...ordenes.keys()] }, 15000);
      if (r.estado === 200) {
        const x = r.json();
        for (const id of x.cancelar) { activos.get(id)?.control.abort(); ordenes.get(id)?.abort(); }
        if (Number.isSafeInteger(x.publicada)) perseguir(x.publicada);
      }
    } catch (e) { marcar(false, e.message); }
  }
}

const ordenes = new Map();
let colaNavegador = Promise.resolve();
async function atenderOrden(o) {
  const control = new AbortController();
  ordenes.set(o.id, control);
  let cuerpo;
  const detenido = () => { if (control.signal.aborted || pausado) throw new Error('detenido desde la ventana del equipo'); };
  try {
    detenido();
    let valor;
    if (o.tipo === 'script' || o.tipo === 'cmd') {
      let pendiente = '', i = 0, envio = Promise.resolve();
      const soltar = () => {
        if (!pendiente) return envio;
        const texto = pendiente.slice(0, 60000), k = i++;
        pendiente = pendiente.slice(texto.length);
        return (envio = envio.then(() => insistir(() => enviar('/v1/orden-parcial', { o: o.id, i: k, texto }, 30000), control.signal, 4)).catch(() => {}));
      };
      const reloj = setInterval(soltar, 700);
      try { valor = await scripts.ejecutar(o.tipo === 'cmd' ? { ...o.datos, tipo: 'cmd' } : o.datos, control.signal, (t) => { if (pendiente.length < 200000) pendiente += t; }); }
      finally { clearInterval(reloj); }
      while (pendiente) await soltar();
      await envio;
    }
    else if (o.tipo === 'actualizar') valor = { resultado: await actualizarAhora() };
    else {
      const turno = colaNavegador.then(() => { detenido(); return visible.orden(o.tipo, o.datos, control.signal); });
      colaNavegador = turno.catch(() => {});
      valor = await turno;
      if (o.tipo === 'captura') ultimaCaptura = { datos: Buffer.from(valor.jpg, 'base64'), fecha: Date.now(), nombre: 'navegador' };
      decir('Navegador: ' + o.tipo + (o.datos.url ? ' ' + String(o.datos.url).slice(0, 120) : ''));
    }
    cuerpo = { o: o.id, valor };
  } catch (e) {
    cuerpo = { o: o.id, error: String(e.message).slice(0, 600) };
  }
  try { await insistir(() => enviar('/v1/orden-fin', cuerpo, 60000)); } catch (e) { decir('No pude entregar una respuesta: ' + e.message); }
  ordenes.delete(o.id);
}
async function escucharOrdenes() {
  let ms = 1000;
  while (true) {
    if (pausado || (nueva && !personaOcupada()) || ordenes.size >= 4) { await dormir(500); continue; }
    try {
      const r = await enviar('/v1/ordenes', { info: INFO }, 40000);
      ms = 1000;
      if (r.estado === 200 && r.json().orden) {
        const o = r.json().orden;
        if (pausado) await enviar('/v1/orden-fin', { o: o.id, error: 'el equipo está detenido desde su ventana' });
        else atenderOrden(o);
      } else if (r.estado !== 200) await dormir(5000);
    } catch { await dormir(ms); ms = Math.min(ms * 2, 3000); }
  }
}

let nueva = null, avisoActualizacion = '', aplicando = false, anunciada = 0, persiguiendo = false;
const personaOcupada = () => enviandoVista > 0 || Date.now() < ocupadoHasta;
async function perseguir(numero) {
  if (VERSION === 'desarrollo' || numero <= anunciada) return;
  anunciada = numero;
  if (persiguiendo) return;
  persiguiendo = true;
  for (let i = 0; i < 90 && !nueva && numeroMaximo(RAIZ, VERSION) < anunciada; i++) {
    try { await actualizarAhora(); } catch (e) { avisoActualizacion = 'no pude actualizar: ' + e.message; }
    if (!nueva) await dormir(Number(process.env.V3D_PRUEBA_CADA || 10000));
  }
  persiguiendo = false;
}
let buscando = null;
const actualizarAhora = () => buscando ||= buscarVersion().finally(() => { buscando = null; });
async function buscarVersion() {
  if (VERSION === 'desarrollo') return (avisoActualizacion = 'versión de desarrollo: no se actualiza');
  if (nueva) return (avisoActualizacion = 'actualización lista, se aplica al terminar lo que está en curso');
  const r = await prepararActualizacion({ raiz: RAIZ, version: VERSION, repositorio: config().repositorio });
  if (r.nueva) nueva = r.nueva;
  avisoActualizacion = r.mensaje;
  decir('Actualización: ' + r.mensaje);
  return r.mensaje;
}
async function actualizar() {
  while (true) {
    let espera = Number(process.env.V3D_CADA_ACTUALIZAR || 600000);
    try { await actualizarAhora(); } catch (e) { espera = Math.min(espera, 60000); avisoActualizacion = 'no pude actualizar: ' + e.message; decir(avisoActualizacion); }
    await dormir(espera);
  }
}

const visible = new Visible(path.join(RAIZ, 'perfiles'), () => panel?.origen, permisoPestana);
scripts = new Scripts(RAIZ, AQUI, decir);

async function accion(a) {
  if (pausado && (['nueva', 'pestana', 'cerrar-pestana', 'navegador'].includes(a.accion) || (a.accion === 'permitir' && a.valor))) throw new Error('el equipo está detenido: presiona Reanudar');
  if (a.accion === 'permitir') {
    scripts.permitir(!!a.valor);
    if (scripts.permitido) fs.writeFileSync(PERMITIDO, new Date().toISOString());
    else fs.rmSync(PERMITIDO, { force: true });
    decir('Permitir que Claude trabaje en este PC: ' + (scripts.permitido ? 'ENCENDIDO' : 'apagado'));
  }
  else if (a.accion === 'ocupado') ocupadoHasta = a.valor ? Date.now() + 8000 : 0;
  else if (a.accion === 'persona') { guardarConfig({ persona: String(a.valor || '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 30) }); }
  else if (a.accion === 'detener') {
    pausado = true;
    try { fs.writeFileSync(DETENIDO, new Date().toISOString()); } catch (e) { decir('No pude guardar el estado detenido: ' + e.message); }
    scripts.permitir(false);
    fs.rmSync(PERMITIDO, { force: true });
    for (const c of ordenes.values()) c.abort();
    for (const c of activos.values()) c.control.abort();
    scripts.detenerTodo();
    entradas.clear();
    for (const cortar of cortarRelevos) cortar();
    await visible.cerrar();
    decir('DETENIDO TODO desde la ventana del programa.');
  } else if (a.accion === 'reanudar') { fs.rmSync(DETENIDO, { force: true }); pausado = false; decir('Reanudado.'); }
  else if (a.accion === 'direccion') {
    const d = direccionValida(a.valor);
    if (!d) throw new Error('esa dirección no es válida: debe empezar por https://');
    guardarConfig({ direcciones: [d] });
    indice = 0;
  } else if (a.accion === 'emparejar') {
    const d = [].concat(config().direcciones || []).map(direccionValida).filter(Boolean)[0];
    if (!d) throw new Error('primero guarda la dirección');
    let aviso;
    const clave = await emparejar(d, a.valor, INFO.nombre, ID, (x) => { aviso = x; });
    guardarConfig({ clave, aviso });
    olvidarInvitacion();
    enlace = '';
    indice = 0;
  } else if (a.accion === 'repositorio') guardarConfig({ repositorio: String(a.valor || '').trim().slice(0, 300) });
  else if (a.accion === 'actualizar') return { mensaje: await actualizarAhora() };
  else if (a.accion === 'navegador') await visible.mostrar();
  else if (a.accion === 'nueva') await visible.orden('nueva', { url: String(a.valor || '') });
  else if (a.accion === 'pestana') await visible.orden('pestana', { pestana: a.valor, frente: true });
  else if (a.accion === 'cerrar-pestana') await visible.orden('cerrar-pestana', { pestana: a.valor });
  else throw new Error('acción desconocida');
  return { mensaje: 'Hecho.' };
}
const estadoPanel = async () => ({
  vistas: { tres: entradaVista(5300, '/?todo=1'), excel: entradaVista(5201, '/') },
  pestanas: await visible.pestanas().catch(() => []),
  megas: Math.round([...vistas.values()].reduce((n, p) => n + p.megas, 0) * 10) / 10,
  version: VERSION, equipo: INFO.nombre, gpu: INFO.gpu, software: INFO.software, conectado: !!enLinea, pausado, permitir: scripts.permitido, elevado: scripts.elevado,
  trabajo: trabajoActual || (scripts.enCurso() ? 'ejecutando un script' : ''), direccion: [].concat(config().direcciones || [])[0] || '', repositorio: config().repositorio || '',
  emparejado: !!config().clave, enlace, falloVista: { tres: !!vistas.get(5300)?.fallo, excel: !!vistas.get(5201)?.fallo }, actualizando: nueva ? (personaOcupada() || activos.size || ordenes.size || scripts.enCurso() ? 'espera' : 'ya') : '', persona: config().persona || '', actualizacion: avisoActualizacion, captura: ultimaCaptura ? ultimaCaptura.fecha : 0, historial: scripts.historial(30),
});

process.title = NOMBRE;
console.log(`\n  ${NOMBRE} ${VERSION}\n  Para cerrarlo: cierra esta ventana o presiona Ctrl+C.\n`);
limpiarRestos();
INFO.cupos = Math.min(8, Math.max(1, Number(config().cupos) || 1));
try {
  await detectarGrafica();
  decir('Tarjeta gráfica: ' + INFO.gpu);
  if (INFO.software) console.log('\n  ¡ATENCIÓN! Este equipo está dibujando por SOFTWARE, sin tarjeta gráfica.\n  Los render serán muy lentos. Actualiza el controlador de video.\n');
} catch (e) {
  decir('ERROR: ' + e.message);
  await dormir(30000);
  salir(1);
}
await abrirVistas();
if (!pausado && fs.existsSync(PERMITIDO)) { scripts.permitir(true); if (scripts.permitido) decir('Claude puede trabajar en este PC (lo marcaste aquí).'); }
if (pausado) decir('Sigue DETENIDO desde la última vez: presiona Reanudar en la ventana.');
panel = await abrirPanel({ html: path.join(AQUI, 'panel.html'), perfil: path.join(PERFILES, 'panel'), estado: estadoPanel, captura: () => ultimaCaptura?.datos, accion, marcos: PUERTOS_VISTA.map((p) => 'http://127.0.0.1:' + (p + DESPLAZA)) });
if (VERSION !== 'desarrollo') { sana = true; fs.writeFileSync(path.join(AQUI, 'sana'), ''); }
decir('Buscando la central…');
enlazar().then(buscarDireccion).catch((e) => decir('No pude enlazar: ' + e.message));
latir();
escucharOrdenes();
actualizar();
let listoDesde = 0, nuevaDesde = 0;
const APLAZA = Number(process.env.V3D_PRUEBA_APLAZA || 30 * 60000);
setInterval(() => {
  if (!nueva) return (listoDesde = nuevaDesde = 0);
  nuevaDesde ||= Date.now();
  const tarde = Date.now() - nuevaDesde >= APLAZA;
  if (pausado || (!tarde && (activos.size || ordenes.size || scripts.enCurso() || personaOcupada()))) return (listoDesde = 0);
  if (!listoDesde) return (listoDesde = Date.now());
  if (aplicando || Date.now() - listoDesde < 2500) return;
  aplicando = true;
  decir('Actualizado. Reiniciando…');
  const m = aplicar(RAIZ, VERSION, nueva);
  if (m.repositorio) guardarConfig({ repositorio: m.repositorio });
  salir(75);
}, 500);
let ms = 1000;
while (true) {
  if (pausado || (nueva && !personaOcupada()) || activos.size >= INFO.cupos) { await dormir(500); continue; }
  try {
    const r = await enviar('/v1/tomar', { info: INFO }, 40000);
    ms = 1000;
    if (r.estado === 200 && r.json().trabajo && !pausado) correr(r.json().trabajo);
    else if (r.estado !== 200) await dormir(5000);
  } catch (e) {
    enLinea = enLinea ?? true;
    marcar(false, e.message);
    if (config().clave) await buscarDireccion();
    await dormir(ms);
    ms = Math.min(ms * 2, 3000);
  }
}
