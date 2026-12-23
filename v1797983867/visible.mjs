import { abrirNavegador, textoConsola } from './navegador.mjs';

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const web = (u) => u === 'about:blank' || /^https?:\/\//i.test(u);

export class Visible {
  constructor(perfiles, panel, permiso) { this.permiso = permiso; this.permisos = new Map(); this.perfiles = perfiles; this.panel = panel; this.base = null; this.nav = null; this.sesiones = new Map(); this.consola = []; this.red = []; this.generacion = 0; this.senal = null; }

  vigente(g) { if (g !== this.generacion || this.senal?.aborted) throw new Error('detenido desde la ventana del equipo'); }

  async preparar(nav) {
    const consola = this.consola, red = this.red, porId = new Map();
    const tope = (l, x) => { l.push(x); if (l.length > 300) l.shift(); };
    nav.eventos.set('Runtime.consoleAPICalled', (x) => { if (x.type !== 'error' && x.type !== 'assert') tope(consola, { tipo: x.type, texto: textoConsola(x) }); });
    nav.eventos.set('Network.requestWillBeSent', (x) => { const e = { metodo: x.request.method, url: x.request.url.slice(0, 500), tipo: x.type }; porId.set(x.requestId, e); tope(red, e); if (porId.size > 600) porId.delete(porId.keys().next().value); });
    nav.http = new Map();
    nav.eventos.set('Network.responseReceived', (x) => { if (x.type === 'Document') nav.http.set(x.loaderId, x.response.status); const e = porId.get(x.requestId); if (e) e.estado = x.response.status; });
    nav.eventos.set('Network.loadingFailed', (x) => { const e = porId.get(x.requestId); if (e) e.fallo = x.errorText; });
    for (const m of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) await nav.cdp(m);
    await nav.cdp('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  }

  async quitar(nav) {
    const p = this.permisos.get(nav.id);
    if (!p) return;
    this.permisos.delete(nav.id);
    p.anular();
    await nav.cdp('Fetch.disable').catch(() => {});
  }

  async conceder(nav, p) {
    this.permisos.set(nav.id, p);
    nav.eventos.set('Fetch.requestPaused', (x) => {
      const cabeceras = Object.entries(x.request.headers).filter(([n]) => n.toLowerCase() !== 'x-v3d-pestana').map(([name, value]) => ({ name, value: String(value) }));
      if (x.request.url.startsWith(p.origen + '/') && this.permisos.get(nav.id) === p) cabeceras.push({ name: 'x-v3d-pestana', value: p.clave });
      nav.cdp('Fetch.continueRequest', { requestId: x.requestId, headers: cabeceras }).catch(() => {});
    });
    nav.eventos.set('Page.frameNavigated', (x) => { if (!x.frame.parentId && !x.frame.url.startsWith(p.origen + '/') && !x.frame.url.startsWith('chrome-error:') && this.permisos.get(nav.id) === p) this.quitar(nav); });
    await nav.cdp('Fetch.enable', { patterns: [{ urlPattern: p.origen + '/*' }] });
  }

  errores() { const l = this.consola; return { push: (t) => { l.push({ tipo: 'error', texto: t }); if (l.length > 300) l.shift(); } }; }

  async lista() {
    if (!this.base?.vivo()) return [];
    const r = await this.base.navegador('Target.getTargets', {}, 10000);
    return r.targetInfos.filter((x) => x.type === 'page');
  }

  async pestanas() {
    return (await this.lista()).map((x) => ({ id: x.targetId, titulo: x.title.slice(0, 80), url: x.url.slice(0, 300), actual: x.targetId === this.nav?.id }));
  }

  async elegir(id) {
    if (!(await this.lista()).some((p) => p.targetId === id)) throw new Error('esa pestaña ya no existe');
    let s = this.sesiones.get(id);
    if (!s) {
      s = await this.base.unir(id, this.errores());
      await this.preparar(s);
      this.sesiones.set(id, s);
    }
    return (this.nav = s);
  }

  async asegurar() {
    const g = this.generacion;
    if (this.base?.vivo()) {
      const l = await this.lista();
      if (this.nav && l.some((x) => x.targetId === this.nav.id)) return this.nav;
      if (l.length) return this.elegir(l[0].targetId);
    }
    await this.cerrar(false);
    this.consola = [];
    this.red = [];
    const base = await abrirNavegador(this.perfiles, 'navegador', { visible: true, errores: this.errores() });
    if (g !== this.generacion) { await base.cerrar(); this.vigente(g); }
    this.base = base;
    await this.preparar(base);
    this.sesiones.set(base.id, base);
    this.vigente(g);
    return (this.nav = base);
  }

  async cerrar(detener = true) {
    if (detener) this.generacion++;
    const n = this.base;
    this.base = this.nav = null;
    this.sesiones.clear();
    for (const p of this.permisos.values()) p.anular();
    this.permisos.clear();
    await n?.cerrar();
  }

  async mostrar() { this.senal = null; const n = await this.asegurar(); await n.cdp('Page.bringToFront'); }

  async url() {
    const h = await this.nav.cdp('Page.getNavigationHistory');
    return h.entries[h.currentIndex].url;
  }

  async permitida() {
    const u = await this.url(), p = this.panel();
    if (!web(u) || (p && u.startsWith(p))) throw new Error('la ventana está en una página que el programa no toca: ' + u.slice(0, 80));
    return u;
  }

  async punto(d) {
    if (Number.isFinite(d.x) && Number.isFinite(d.y)) return { x: d.x, y: d.y };
    const js = `(()=>{const s=${JSON.stringify(d.selector || null)},t=${JSON.stringify(d.texto_en_pagina || null)};let e=null;if(s)e=document.querySelector(s);else if(t){const b=t.toLowerCase();const l=[...document.querySelectorAll('a,button,input,select,textarea,summary,label,[role],[onclick]')].filter(x=>x.getClientRects().length);const n=x=>(x.innerText||x.value||x.getAttribute('aria-label')||x.placeholder||'').trim().toLowerCase();e=l.find(x=>n(x)===b)||l.find(x=>n(x).includes(b));}if(!e)return null;e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`;
    const p = await this.nav.evaluar(js, 30000);
    if (!p) throw new Error('no encontré ese elemento en la página');
    return p;
  }

  async orden(tipo, d, senal) {
    this.senal = senal || null;
    const g = this.generacion;
    this.vigente(g);
    if (tipo === 'cerrar') { await this.cerrar(); return { cerrado: true }; }
    if (tipo === 'pestanas') return { pestanas: await this.pestanas() };
    let nav = await this.asegurar();
    if (tipo === 'cerrar-pestana') {
      await this.base.navegador('Target.closeTarget', { targetId: String(d.pestana) });
      this.sesiones.delete(d.pestana);
      this.permisos.get(d.pestana)?.anular();
      this.permisos.delete(d.pestana);
      if (this.nav?.id === d.pestana) this.nav = null;
      return { cerrada: d.pestana };
    }
    if (d.pestana) nav = await this.elegir(d.pestana);
    if (tipo === 'pestana') { await nav.cdp('Page.bringToFront'); return { pestana: nav.id, url: await this.url() }; }
    if (tipo === 'nueva') {
      const r = await this.base.navegador('Target.createTarget', { url: 'about:blank' });
      this.vigente(g);
      nav = await this.elegir(r.targetId);
      if (!d.url) { await nav.cdp('Page.bringToFront'); return { pestana: nav.id }; }
      tipo = 'abrir';
    }
    if (tipo === 'abrir') {
      let u = String(d.url || '').trim();
      if (!/^[a-z][a-z0-9+.-]*:/i.test(u) || /^[\w.-]+:\d/.test(u)) u = 'https://' + u;
      const p = this.panel();
      if (!web(u) || (p && u.startsWith(p))) throw new Error('solo se abren direcciones http o https');
      await nav.cdp('Page.bringToFront');
      this.vigente(g);
      const permiso = this.permiso?.(u);
      await this.quitar(nav);
      if (permiso) { u = permiso.url; await this.conceder(nav, permiso); }
      const r = await nav.cdp('Page.navigate', { url: u }, 60000);
      for (let i = 0; i < 20 && r.loaderId && !nav.http.has(r.loaderId); i++) await dormir(50);
      const codigo = nav.http.get(r.loaderId);
      if (codigo >= 400) throw new Error('no pude abrir: HTTP ' + codigo + (r.errorText ? ' (' + r.errorText + ')' : ''));
      if (r.errorText) throw new Error('no pude abrir (sin respuesta HTTP): ' + r.errorText);
      for (let i = 0; i < 300; i++) {
        await dormir(100);
        this.vigente(g);
        try { if (await nav.evaluar('document.readyState', 10000) === 'complete') break; } catch {}
      }
      return { pestana: nav.id, url: await this.permitida(), titulo: await nav.evaluar('document.title', 10000) };
    }
    if (tipo === 'consola') return { mensajes: this.consola.slice(-200) };
    if (tipo === 'red') return { peticiones: this.red.slice(-200) };
    const url = await this.permitida();
    this.vigente(g);
    if (tipo === 'leer') return { url, ...(await nav.evaluar(`(()=>{const s=${JSON.stringify(d.selector || null)};const e=s?document.querySelector(s):document.body;return{titulo:document.title,encontrado:!!e,texto:(e?.innerText??'').slice(0,100000)}})()`, 30000)) };
    if (tipo === 'js') return { url, valor: await nav.evaluar(String(d.codigo || ''), Math.min(600, Number(d.limite) || 60) * 1000) };
    if (tipo === 'captura') return { url, jpg: (await nav.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80 })).data };
    if (tipo === 'clic') {
      const p = await this.punto(d);
      this.vigente(g);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await nav.cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
      return { clic: p };
    }
    if (tipo === 'escribir') {
      if (d.selector) {
        const ok = await nav.evaluar(`(()=>{const e=document.querySelector(${JSON.stringify(d.selector)});if(!e)return false;e.focus();e.select?.();return true})()`, 30000);
        if (!ok) throw new Error('no encontré ese elemento en la página');
      }
      this.vigente(g);
      if (d.texto) await nav.cdp('Input.insertText', { text: String(d.texto) });
      if (d.enter) for (const type of ['keyDown', 'keyUp']) await nav.cdp('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
      return { escrito: true };
    }
    throw new Error('orden desconocida');
  }
}
