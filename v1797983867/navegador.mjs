import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export const SIN_FRENO = ['--force_high_performance_gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling'];
const OPC = ['--headless=new', '--use-angle=d3d11', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--mute-audio', '--hide-scrollbars', '--force-color-profile=srgb', '--no-first-run', '--no-default-browser-check'];
export const textoConsola = (x) => x.args.map((a) => a.value !== undefined ? (typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value)) : a.description || a.type).join(' ').slice(0, 300);

export function buscarNavegador() {
  const e = process.env;
  const lista = [e.V3D_NAVEGADOR,
    ...[e.ProgramFiles, e['ProgramFiles(x86)'], e.LOCALAPPDATA].filter(Boolean).map((b) => path.join(b, 'Google/Chrome/Application/chrome.exe')),
    ...[e['ProgramFiles(x86)'], e.ProgramFiles].filter(Boolean).map((b) => path.join(b, 'Microsoft/Edge/Application/msedge.exe'))];
  const f = lista.find((x) => x && fs.existsSync(x));
  if (!f) throw new Error('no encontré Chrome ni Edge en este equipo');
  return f;
}

const enUso = new Set();
export const navegadores = new Set();
export const matar = (p) => { if (p.exitCode === null && p.pid) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export async function abrirNavegador(perfiles, perfil, { errores, visible = false, alCerrar } = {}) {
  let nombre = perfil, i = 1;
  while (enUso.has(nombre)) nombre = perfil + '-' + ++i;
  enUso.add(nombre);
  const dir = path.join(perfiles, nombre);
  fs.mkdirSync(dir, { recursive: true });
  const marca = path.join(dir, 'DevToolsActivePort');
  fs.rmSync(marca, { force: true });
  const opciones = visible ? [...(process.env.V3D_PRUEBA_OCULTO ? ['--headless=new'] : []), '--no-first-run', '--no-default-browser-check', '--disable-sync', '--new-window', '--window-size=1280,860', ...SIN_FRENO] : OPC;
  const proc = spawn(buscarNavegador(), [...opciones, '--remote-debugging-pipe', '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: !visible });
  navegadores.add(proc);
  const salida = proc.stdio[3], entrada = proc.stdio[4];
  salida.on('error', () => {});
  entrada.on('error', () => {});
  let id = 0, resto = [], abierto = true;
  const pendientes = new Map(), sesiones = new Map();
  const caer = () => { abierto = false; for (const p of pendientes.values()) p.mal(new Error('el navegador se cerró')); pendientes.clear(); };
  const enviar = (method, params = {}, plazo = 60000, sessionId) => new Promise((ok, mal) => {
    if (!abierto) return mal(new Error('el navegador se cerró'));
    const n = ++id;
    const reloj = setTimeout(() => { pendientes.delete(n); mal(new Error('Timeout ' + plazo + 'ms exceeded en ' + method)); }, plazo);
    pendientes.set(n, { ok: (v) => { clearTimeout(reloj); ok(v); }, mal: (e) => { clearTimeout(reloj); mal(e); } });
    salida.write(JSON.stringify({ id: n, method, params, sessionId }) + '\0');
  });
  const recibir = (m) => {
    if (m.id) {
      const p = pendientes.get(m.id);
      if (!p) return;
      pendientes.delete(m.id);
      return m.error ? p.mal(new Error(m.error.message)) : p.ok(m.result);
    }
    const s = sesiones.get(m.sessionId);
    if (!s) return;
    const x = m.params;
    if (m.method === 'Runtime.consoleAPICalled' && (x.type === 'error' || x.type === 'assert')) s.errores?.push(textoConsola(x));
    if (m.method === 'Log.entryAdded' && x.entry.level === 'error') s.errores?.push(String(x.entry.text).slice(0, 300));
    if (m.method === 'Runtime.exceptionThrown') { const d = x.exceptionDetails; s.errores?.push(String(d.exception?.description || d.exception?.value || d.text).split('\n    at ')[0].replace(/^\w*Error: /, '').slice(0, 300)); }
    s.eventos.get(m.method)?.(x);
  };
  entrada.on('data', (c) => {
    let desde = 0, fin;
    while ((fin = c.indexOf(0, desde)) >= 0) {
      resto.push(c.subarray(desde, fin));
      const texto = Buffer.concat(resto).toString('utf8');
      resto = [];
      desde = fin + 1;
      recibir(JSON.parse(texto));
    }
    if (desde < c.length) resto.push(c.subarray(desde));
  });
  entrada.on('close', caer);
  proc.on('error', caer);
  proc.on('exit', () => { caer(); navegadores.delete(proc); enUso.delete(nombre); alCerrar?.(); });
  const unir = async (targetId, errores) => {
    const { sessionId } = await enviar('Target.attachToTarget', { targetId, flatten: true });
    const eventos = new Map();
    sesiones.set(sessionId, { eventos, errores });
    const cdp = (method, params, plazo) => enviar(method, params, plazo, sessionId);
    const evaluar = async (js, plazo, envolver = 'v') => {
      const r = await cdp('Runtime.evaluate', { expression: `(()=>{let v=(0,eval)(${JSON.stringify(js)});if(typeof v==='function')v=v();return ${envolver}})()`, awaitPromise: true, returnByValue: true, userGesture: true }, plazo);
      if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails.exception?.value || r.exceptionDetails.text));
      return r.result.unserializableValue !== undefined ? Number(r.result.unserializableValue) : r.result.value ?? null;
    };
    return { id: targetId, cdp, evaluar, eventos };
  };
  const cerrar = async () => {
    if (abierto) {
      enviar('Browser.close', {}, 5000).catch(() => {});
      for (let k = 0; k < 50 && proc.exitCode === null; k++) await dormir(100);
    }
    matar(proc);
    navegadores.delete(proc);
    enUso.delete(nombre);
  };
  try {
    let pagina;
    for (let k = 0; k < 300 && !pagina; k++) {
      pagina = (await enviar('Target.getTargets', {}, 30000)).targetInfos.find((x) => x.type === 'page');
      if (!pagina) await dormir(100);
    }
    if (!pagina) throw new Error('el navegador no abrió ninguna página');
    const s = await unir(pagina.targetId, errores);
    return { ...s, unir, navegador: (method, params, plazo) => enviar(method, params, plazo), cerrar, proc, vivo: () => abierto && proc.exitCode === null };
  } catch (e) {
    await cerrar();
    throw e;
  }
}
