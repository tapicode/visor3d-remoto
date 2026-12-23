import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const MAX_SALIDA = 200 * 1024;
const MAX_TEXTO = 200 * 1024;

export class Scripts {
  constructor(raiz, codigo, decir) {
    this.dir = path.join(raiz, 'scripts');
    this.registro = path.join(raiz, 'historial.jsonl');
    this.lanzar = path.join(codigo, 'lanzar.ps1');
    this.decir = decir;
    this.permitido = false;
    this.procesos = new Set();
    const g = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/groups'], { encoding: 'latin1', windowsHide: true });
    this.elevado = g.status !== 0 || !/S-1-16-\d+/.test(g.stdout || '') || /S-1-16-(12288|16384)/.test(g.stdout);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  permitir(v) { this.permitido = v && !this.elevado; }
  enCurso() { return this.procesos.size > 0; }
  anotar(o) {
    try { if (fs.statSync(this.registro).size > 5 * 1024 * 1024) fs.renameSync(this.registro, this.registro.replace('.jsonl', '-anterior.jsonl')); } catch {}
    fs.appendFileSync(this.registro, JSON.stringify({ fecha: new Date().toISOString(), ...o }) + '\n', 'utf8');
  }

  historial(n) {
    let l = [];
    try { l = fs.readFileSync(this.registro, 'utf8').slice(-1024 * 1024).split('\n').flatMap((x) => { try { return [JSON.parse(x)]; } catch { return []; } }); } catch {}
    const m = new Map();
    for (const x of l) m.set(x.id, { ...m.get(x.id), ...x, fecha: m.get(x.id)?.fecha || x.fecha });
    return [...m.values()].slice(-n).reverse().map((x) => ({ fecha: x.fecha, tipo: x.tipo, texto: String(x.texto || '').slice(0, 4000), resultado: x.resultado || 'en curso', salida: String(x.salida || '').slice(-2000) }));
  }

  detenerTodo() {
    for (const p of this.procesos) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true });
  }

  async ejecutar(d, senal, alSalir) {
    const tipo = ['node', 'cmd'].includes(d.tipo) ? d.tipo : 'powershell';
    const texto = String(d.texto ?? '');
    const id = randomBytes(6).toString('hex');
    const limite = Math.min(3600, Math.max(1, Number(d.limite) || 120));
    if (!texto || texto.length > MAX_TEXTO) throw new Error('script vacío o demasiado grande');
    this.anotar({ id, tipo, texto, limite_s: limite });
    const rechazar = (m) => { this.anotar({ id, resultado: 'rechazado: ' + m }); this.decir('Script rechazado: ' + m); throw new Error(m); };
    if (this.elevado) rechazar('el programa está abierto como administrador y así no ejecuta scripts');
    if (!this.permitido) rechazar('"Permitir scripts" está apagado en ese equipo');
    if (senal.aborted) rechazar('detenido');
    const archivo = path.join(this.dir, id + { node: '.mjs', cmd: '.cmd', powershell: '.ps1' }[tipo]);
    fs.writeFileSync(archivo, tipo === 'cmd' ? '@echo off\r\nchcp 65001 >nul\r\n' + texto.replace(/\r?\n/g, '\r\n') + '\r\n' : (tipo === 'node' ? '' : '\uFEFF') + texto, 'utf8');
    this.decir(`SCRIPT (${tipo}): ${texto.split('\n')[0].slice(0, 100)}`);
    const t = Date.now();
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.lanzar], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: this.dir, env: { ...process.env, V3D_TIPO: tipo, V3D_SCRIPT: archivo, V3D_NODE: process.execPath } });
    this.procesos.add(p);
    const salidas = { salida: [], errores: [] }, largos = { salida: 0, errores: 0 };
    let cortado = false, motivo = '';
    const juntar = (k) => (c) => { alSalir?.(c.toString('utf8')); const q = MAX_SALIDA - largos[k]; if (c.length > q) cortado = true; if (q > 0) { salidas[k].push(c.subarray(0, q)); largos[k] += Math.min(q, c.length); } };
    p.stdout.on('data', juntar('salida'));
    p.stderr.on('data', juntar('errores'));
    const cortar = (m) => { motivo = m; spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); };
    const reloj = setTimeout(() => cortar('tiempo agotado'), limite * 1000);
    const cancelar = () => cortar('cancelado');
    senal.addEventListener('abort', cancelar);
    const codigo = await new Promise((ok) => { p.on('close', ok); p.on('error', () => ok(-1)); });
    clearTimeout(reloj);
    senal.removeEventListener('abort', cancelar);
    this.procesos.delete(p);
    fs.rmSync(archivo, { force: true });
    const r = { codigo, salida: Buffer.concat(salidas.salida).toString('utf8'), errores: Buffer.concat(salidas.errores).toString('utf8'), cortado, motivo, s: Math.round((Date.now() - t) / 100) / 10 };
    this.anotar({ id, resultado: motivo || (codigo === 0 ? 'terminó bien' : 'código ' + codigo), salida: (r.salida + r.errores).slice(-4000) });
    return r;
  }
}
