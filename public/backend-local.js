'use strict';

/*
 * Motor local para la versión de archivo único (sin servidor ni instalación).
 * Atiende las mismas rutas /api/... que el servidor y guarda los datos en el
 * navegador (IndexedDB). Las reglas que en la versión con servidor controla
 * SQLite se controlan acá, antes de guardar cada cambio:
 *   - nunca se descuenta más que el importe total de la retención;
 *   - beneficiario obligatorio en judiciales; cédula única y válida; etc.
 * Los importes se guardan en centésimos (enteros).
 */
(function () {
  const TIPOS_DESCUENTO = ['1Q', '2Q', 'Egresos', 'Ajustes', 'Licencias', 'Aguinaldo'];
  const NOMBRE_BD = 'sistema-retenciones';
  const ALMACEN = 'datos';
  const VERSION_DATOS = 1;

  // ── Empresas del sistema ──
  // Cada empresa es un sistema aparte: sus datos se guardan en el navegador con su propia clave
  // y en GitHub en su propia carpeta. SHI sigue usando los lugares de siempre (son los datos que ya estaban cargados).
  const EMPRESAS_SISTEMA = {
    aglh: { nombre: 'AGLH', registro: 'estado-aglh', prefijo: 'empresas/aglh/' },
    shi: { nombre: 'SHI', registro: 'estado', prefijo: '' },
  };
  const EMPRESA_ORIGINAL = 'shi';
  const CLAVE_EMPRESA = 'ret.empresaSistema';
  let empresaActual = (() => { try { const v = localStorage.getItem(CLAVE_EMPRESA); return EMPRESAS_SISTEMA[v] ? v : EMPRESA_ORIGINAL; } catch { return EMPRESA_ORIGINAL; } })();
  let CLAVE = EMPRESAS_SISTEMA[empresaActual].registro;

  class ErrorValidacion extends Error {
    constructor(mensaje, status = 400) { super(mensaje); this.status = status; }
  }

  // ── Persistencia (IndexedDB) ──

  function abrirBD() {
    return new Promise((resolve, reject) => {
      let pedido;
      try { pedido = indexedDB.open(NOMBRE_BD, 1); } catch (e) { reject(e); return; }
      pedido.onupgradeneeded = () => pedido.result.createObjectStore(ALMACEN);
      pedido.onsuccess = () => resolve(pedido.result);
      pedido.onerror = () => reject(pedido.error);
      pedido.onblocked = () => reject(new Error('Base bloqueada'));
    });
  }

  let bd = null;
  async function conexion() {
    if (!bd) {
      bd = await abrirBD();
      bd.onclose = () => { bd = null; };
      bd.onversionchange = () => { bd.close(); bd = null; };
    }
    return bd;
  }

  async function leerRegistro(clave) {
    const b = await conexion();
    return new Promise((resolve, reject) => {
      const tx = b.transaction(ALMACEN, 'readonly');
      const p = tx.objectStore(ALMACEN).get(clave);
      p.onsuccess = () => resolve(p.result === undefined ? null : p.result);
      p.onerror = () => reject(p.error);
    });
  }

  async function guardarRegistro(clave, valor) {
    const b = await conexion();
    return new Promise((resolve, reject) => {
      const tx = b.transaction(ALMACEN, 'readwrite');
      if (valor === null) tx.objectStore(ALMACEN).delete(clave); else tx.objectStore(ALMACEN).put(valor, clave);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Escritura cancelada'));
    });
  }

  // ── Usuario y contraseña ──
  // La contraseña nunca se guarda: de ella se deriva (PBKDF2) una llave AES-GCM que
  // cifra los datos y la clave de GitHub guardados en este navegador. Sin la
  // contraseña, lo guardado en la compu no se puede leer.

  const CLAVE_CUENTA = 'ret.cuenta';
  const ITERACIONES = 310000;
  let llave = null;
  let usuarioActual = '';

  class ErrorBloqueado extends Error { constructor() { super('Ingresá con tu usuario y contraseña.'); this.bloqueado = true; } }

  const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  const deB64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

  function leerCuenta() {
    try { return JSON.parse(localStorage.getItem(CLAVE_CUENTA) || 'null'); } catch { return null; }
  }

  async function derivarLlave(contrasena, sal, iteraciones) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(contrasena), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: sal, iterations: iteraciones, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function cifrar(valor, conLlave = llave) {
    if (!conLlave) throw new ErrorBloqueado();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const datos = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, conLlave, new TextEncoder().encode(JSON.stringify(valor)));
    return { cifrado: 1, iv, datos };
  }

  async function descifrar(registro, conLlave = llave) {
    if (!registro || !registro.cifrado) return registro; // dato anterior a la contraseña
    if (!conLlave) throw new ErrorBloqueado();
    const plano = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: registro.iv }, conLlave, registro.datos);
    return JSON.parse(new TextDecoder().decode(plano));
  }

  async function leerEstado() { return descifrar(await leerRegistro(CLAVE)); }
  async function guardarEstado(valor) { await guardarRegistro(CLAVE, await cifrar(valor)); }

  function normalizarUsuario(u) { return String(u || '').trim().toLowerCase(); }

  async function desbloquear(nuevaLlave, usuario) {
    llave = nuevaLlave;
    usuarioActual = usuario;
    // Pasa al formato cifrado lo que estuviera guardado sin cifrar (versiones anteriores).
    const registro = await leerRegistro(CLAVE);
    if (registro && !registro.cifrado) await guardarRegistro(CLAVE, await cifrar(registro));
    let nube = await descifrar(await leerRegistro('nube'));
    try {
      const vieja = JSON.parse(localStorage.getItem('ret.nube') || 'null');
      if (!nube && vieja && vieja.token) nube = vieja;
      localStorage.removeItem('ret.nube');
    } catch { /* sin almacenamiento */ }
    nubeCfg = nube && nube.token && nube.repo ? nube : null;
    if (nubeCfg) await guardarRegistro('nube', await cifrar(nubeCfg));
  }

  async function crearCuenta(usuario, contrasena, repetida) {
    if (leerCuenta()) throw new ErrorValidacion('Ya hay un usuario creado en este navegador.');
    const u = normalizarUsuario(usuario);
    if (!/^[a-z0-9._@+-]{3,80}$/.test(u)) throw new ErrorValidacion('El usuario debe tener entre 3 y 80 letras o números, sin espacios ni tildes (puede ser tu correo, por ejemplo nombre@empresa.com).');
    if (!String(contrasena || '').length) throw new ErrorValidacion('Escribí una contraseña.');
    if (contrasena !== repetida) throw new ErrorValidacion('Las dos contraseñas no coinciden.');
    const sal = crypto.getRandomValues(new Uint8Array(16));
    const nueva = await derivarLlave(contrasena, sal, ITERACIONES);
    const verif = await cifrar({ usuario: u }, nueva);
    await desbloquear(nueva, u);
    localStorage.setItem(CLAVE_CUENTA, JSON.stringify({ usuario: u, sal: b64(sal), iteraciones: ITERACIONES, verif: { iv: b64(verif.iv), datos: b64(verif.datos) } }));
    return { usuario: u };
  }

  async function ingresar(usuario, contrasena) {
    const c = leerCuenta();
    if (!c) throw new ErrorValidacion('Todavía no hay un usuario creado.');
    const incorrecto = new ErrorValidacion('Usuario o contraseña incorrectos.');
    if (normalizarUsuario(usuario) !== c.usuario) { await new Promise((r) => setTimeout(r, 600)); throw incorrecto; }
    const candidata = await derivarLlave(String(contrasena || ''), deB64(c.sal), c.iteraciones);
    try {
      await descifrar({ cifrado: 1, iv: deB64(c.verif.iv), datos: deB64(c.verif.datos) }, candidata);
    } catch {
      throw incorrecto;
    }
    await desbloquear(candidata, c.usuario);
    return { usuario: c.usuario };
  }

  async function cambiarContrasena(actual, nueva, repetida) {
    const c = leerCuenta();
    if (!c || !llave) throw new ErrorBloqueado();
    const vieja = await derivarLlave(String(actual || ''), deB64(c.sal), c.iteraciones);
    try { await descifrar({ cifrado: 1, iv: deB64(c.verif.iv), datos: deB64(c.verif.datos) }, vieja); } catch { throw new ErrorValidacion('La contraseña actual no es correcta.'); }
    if (!String(nueva || '').length) throw new ErrorValidacion('Escribí la contraseña nueva.');
    if (nueva !== repetida) throw new ErrorValidacion('Las dos contraseñas nuevas no coinciden.');
    await iniciar();
    const sal = crypto.getRandomValues(new Uint8Array(16));
    const llaveNueva = await derivarLlave(nueva, sal, ITERACIONES);
    const verif = await cifrar({ usuario: c.usuario }, llaveNueva);
    await guardarRegistro(CLAVE, await cifrar(estado, llaveNueva));
    for (const emp of Object.values(EMPRESAS_SISTEMA)) {
      if (emp.registro === CLAVE) continue;
      const otro = await leerRegistro(emp.registro);
      if (otro) await guardarRegistro(emp.registro, await cifrar(await descifrar(otro), llaveNueva));
    }
    await guardarRegistro('nube', nubeCfg ? await cifrar(nubeCfg, llaveNueva) : null);
    const pruebaAdmin = await leerPruebaAdmin();
    await guardarRegistro('admin', pruebaAdmin ? await cifrar(pruebaAdmin, llaveNueva) : null);
    localStorage.setItem(CLAVE_CUENTA, JSON.stringify({ usuario: c.usuario, sal: b64(sal), iteraciones: ITERACIONES, verif: { iv: b64(verif.iv), datos: b64(verif.datos) } }));
    llave = llaveNueva;
    return { ok: true };
  }

  // Olvidé la contraseña: se borra lo guardado en este navegador (los datos de GitHub no se tocan).
  async function olvideContrasena() {
    for (const emp of Object.values(EMPRESAS_SISTEMA)) await guardarRegistro(emp.registro, null);
    await guardarRegistro('nube', null);
    await guardarRegistro('admin', null);
    try { localStorage.removeItem(CLAVE_CUENTA); localStorage.removeItem('ret.nube'); localStorage.setItem('ret.sinEjemplos', '1'); } catch { /* sin almacenamiento */ }
    llave = null; estado = null; nubeCfg = null;
  }

  function salir() { llave = null; estado = null; nubeCfg = null; usuarioActual = ''; pruebaAdminCache = undefined; }

  // ── Administrador ──
  // La clave de administrador se guarda en los datos compartidos solo como un resumen (hash) con sal.
  // En cada computadora donde se ingresó bien, queda una prueba cifrada con la contraseña del usuario.
  // Mientras no haya clave de administrador, todos pueden todo (como antes).
  let pruebaAdminCache;
  async function leerPruebaAdmin() {
    if (pruebaAdminCache !== undefined) return pruebaAdminCache;
    try { pruebaAdminCache = (await descifrar(await leerRegistro('admin'))) || null; } catch { pruebaAdminCache = null; }
    return pruebaAdminCache;
  }
  async function guardarPruebaAdmin(v) { pruebaAdminCache = v || null; await guardarRegistro('admin', v ? await cifrar(v) : null); }
  async function resumenClaveAdmin(clave, sal, iteraciones) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(clave)), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: iteraciones }, base, 256);
    return b64(new Uint8Array(bits));
  }
  // Perfiles de usuario: qué solapas ve cada uno. Los asigna el administrador por nombre de usuario.
  // Mientras no se asignó ningún perfil, todos ven todo (como antes). Quien tiene la clave de administrador ve todo.
  const PERFILES = ['admin', 'retenciones', 'descuentos', 'pagos'];
  const claveUsuario = (u) => String(u || '').trim().toLowerCase();
  // Un usuario puede tener varios perfiles: se guarda un texto si es uno solo (como antes) o una lista si son varios.
  const comoLista = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((x) => PERFILES.includes(x));
  function perfilesDe(e, usuario, esAdmin) {
    const asignados = e.perfiles || {};
    if (esAdmin) return ['admin'];
    if (!Object.keys(asignados).length) return ['admin'];
    return comoLista(asignados[claveUsuario(usuario)]);
  }
  async function permisos() {
    await iniciar();
    const cfg = estado.admin;
    const conClave = !cfg || !cfg.hash ? true : Boolean((await leerPruebaAdmin()) && (await leerPruebaAdmin()).hash === cfg.hash);
    return {
      configurado: Boolean(cfg && cfg.hash), admin: conClave,
      usuario: usuarioActual, ...(() => {
        const perfiles = perfilesDe(estado, usuarioActual, Boolean(cfg && cfg.hash) && conClave);
        // "perfil" queda por compatibilidad: el principal (Admin si lo tiene), o null si no tiene ninguno.
        return { perfiles, perfil: perfiles.includes('admin') ? 'admin' : perfiles[0] || null };
      })(),
      perfilesActivos: Object.keys(estado.perfiles || {}).length > 0,
    };
  }
  // Lista de usuarios para asignar perfiles: los que ya tienen perfil y los que aparecen en el historial.
  async function usuariosPerfiles() {
    await iniciar();
    const asignados = estado.perfiles || {};
    const nombres = new Map();
    for (const h of estado.historial || []) if (h.usuario && !nombres.has(claveUsuario(h.usuario))) nombres.set(claveUsuario(h.usuario), h.usuario.trim());
    for (const k of Object.keys(asignados)) if (!nombres.has(k)) nombres.set(k, k);
    return [...nombres].map(([k, nombre]) => ({ usuario: nombre, perfiles: comoLista(asignados[k]), perfil: comoLista(asignados[k])[0] || null }))
      .sort((a, b) => a.usuario.localeCompare(b.usuario, 'es'));
  }
  async function asignarPerfil(datos) {
    await iniciar();
    if (!estado.admin || !estado.admin.hash) throw new ErrorValidacion('Primero creá la clave de administrador: los perfiles los asigna el administrador.');
    await exigirAdmin('asignar perfiles');
    const k = claveUsuario(datos.usuario);
    if (!k) throw new ErrorValidacion('Escribí el nombre de usuario.');
    if (k.length > 60) throw new ErrorValidacion('El nombre de usuario es muy largo.');
    const pedidos = Array.isArray(datos.perfiles) ? datos.perfiles : datos.perfil ? [datos.perfil] : [];
    if (pedidos.some((x) => !PERFILES.includes(x))) throw new ErrorValidacion('Elegí un perfil de la lista.');
    const perfiles = PERFILES.filter((x) => pedidos.includes(x));
    const TXT = { admin: 'Admin', retenciones: 'Retenciones', descuentos: 'Descuento', pagos: 'Pago' };
    registroPendiente = { accion: perfiles.length ? (perfiles.length > 1 ? 'Perfiles asignados' : 'Perfil asignado') : 'Perfil quitado', detalle: `${String(datos.usuario).trim()}${perfiles.length ? ` · ${perfiles.map((x) => TXT[x]).join(', ')}` : ''}` };
    await modificar((e) => {
      const p = { ...(e.perfiles || {}) };
      if (perfiles.length) p[k] = perfiles.length === 1 ? perfiles[0] : perfiles; else delete p[k];
      if (Object.keys(p).length) e.perfiles = p; else delete e.perfiles;
    });
    return usuariosPerfiles();
  }
  // Algunos reportes son solo de ciertos perfiles: el historial de cambios, solo del Admin.
  async function tieneAlgunPerfil(perfiles) {
    return (await permisos()).perfiles.some((x) => perfiles.includes(x));
  }
  async function exigirPerfil(perfiles, mensaje) {
    if (!(await tieneAlgunPerfil(perfiles))) throw new ErrorValidacion(mensaje, 403);
  }
  const SOLO_ADMIN_HISTORIAL = 'El historial de cambios lo ve solo el perfil Admin.';
  async function exigirAdmin(que) {
    if (!(await permisos()).admin) throw new ErrorValidacion(`Solo el administrador puede ${que}.`, 403);
  }
  async function configurarAdmin(datos) {
    await iniciar();
    const p = await permisos();
    if (p.configurado && !p.admin) throw new ErrorValidacion('Ya hay una clave de administrador. Para cambiarla, primero ingresá con la clave actual.', 403);
    const clave = String(datos.clave || '');
    if (!clave) throw new ErrorValidacion('Escribí la clave de administrador.');
    if (clave !== String(datos.clave2 || '')) throw new ErrorValidacion('Las dos claves no coinciden.');
    const sal = crypto.getRandomValues(new Uint8Array(16));
    const cfg = { sal: b64(sal), iteraciones: 200000, hash: await resumenClaveAdmin(clave, sal, 200000), definido_por: usuarioActual || '', fecha: ahora() };
    registroPendiente = { accion: p.configurado ? 'Clave de administrador cambiada' : 'Clave de administrador creada', detalle: '' };
    await modificar((e) => { e.admin = cfg; });
    await guardarPruebaAdmin({ hash: cfg.hash });
    return permisos();
  }
  async function ingresarAdmin(datos) {
    await iniciar();
    const cfg = estado.admin;
    if (!cfg || !cfg.hash) throw new ErrorValidacion('Todavía no hay clave de administrador.');
    const hash = await resumenClaveAdmin(String(datos.clave || ''), deB64(cfg.sal), cfg.iteraciones);
    if (hash !== cfg.hash) { await new Promise((r) => setTimeout(r, 600)); throw new ErrorValidacion('La clave de administrador no es correcta.'); }
    await guardarPruebaAdmin({ hash });
    return permisos();
  }
  async function salirAdmin() { await guardarPruebaAdmin(null); return permisos(); }
  // Olvidé la clave de administrador: se crea una nueva probando que se tiene la clave de GitHub
  // con permiso de escritura sobre el repositorio de datos (quien la tiene ya puede cambiar todos los datos).
  async function restablecerAdmin(datos) {
    await iniciar();
    const token = String(datos.token || '').trim();
    // En la web, quien ingresó con Google con un correo de ADMIN_EMAILS no necesita la clave de GitHub.
    const porGoogle = !token && Boolean((await servidor())?.admin);
    if (!token && !porGoogle) throw new ErrorValidacion('Pegá la clave (token) de GitHub.');
    const clave = String(datos.clave || '');
    if (!clave) throw new ErrorValidacion('Escribí la clave de administrador nueva.');
    if (clave !== String(datos.clave2 || '')) throw new ErrorValidacion('Las dos claves no coinciden.');
    if (!porGoogle) {
      const repo = (nubeCfg && nubeCfg.repo) || REPO_DATOS;
      const res = await github({ repo, token }, 'GET', `/repos/${repo}`).catch((e) => { throw new ErrorValidacion(e.message); });
      if (res.status === 404) throw new ErrorValidacion('Esa clave de GitHub no tiene acceso al repositorio de datos.');
      if (!res.ok) throw new ErrorValidacion(`GitHub respondió ${res.status}.`);
      const info = await res.json();
      if (!info.permissions || info.permissions.push !== true) throw new ErrorValidacion('Esa clave de GitHub no tiene permiso para escribir en el repositorio de datos.');
    }
    const sal = crypto.getRandomValues(new Uint8Array(16));
    const cfg = { sal: b64(sal), iteraciones: 200000, hash: await resumenClaveAdmin(clave, sal, 200000), definido_por: usuarioActual || '', fecha: ahora() };
    registroPendiente = { accion: 'Clave de administrador restablecida', detalle: '' };
    await modificar((e) => { e.admin = cfg; });
    await guardarPruebaAdmin({ hash: cfg.hash });
    return permisos();
  }

  function cuenta() {
    const c = leerCuenta();
    return { existe: Boolean(c), usuario: c ? c.usuario : '', desbloqueada: Boolean(llave) };
  }

  // ── Estado en memoria ──

  let estado = null;
  let iniciando = null;

  function estadoVacio() {
    return { version: VERSION_DATOS, sig: 1, entidades: [], colaboradores: [], empresas: [], retenciones: [], descuentos: [], cierres: [], pagos: [], historial: [], ultimoRespaldo: null, modificado: null };
  }

  async function iniciar() {
    if (!llave) throw new ErrorBloqueado();
    if (estado) return;
    if (!iniciando) {
      iniciando = (async () => {
        const disponibles = await empresasPermitidas();
        if (!disponibles.length) throw new ErrorSinEmpresa();
        if (!disponibles.includes(empresaActual)) usarEmpresa(disponibles[0]);
        // En la web la clave de GitHub está en el servidor: si este navegador todavía no se conectó (por ejemplo,
        // porque cuando creó su usuario aún no tenía acceso a ninguna empresa), se conecta solo.
        if (!configNube() && (await servidor())?.github) await guardarConfigNube({ repo: REPO_DATOS, token: SERVIDOR });
        let e = await leerEstado();
        if (!e && empresaActual !== EMPRESA_ORIGINAL) {
          // Empresa nueva: arranca vacía, con la misma clave de administrador que SHI (si está en esta computadora).
          e = estadoVacio();
          try { const orig = await descifrar(await leerRegistro(EMPRESAS_SISTEMA[EMPRESA_ORIGINAL].registro)); if (orig && orig.admin) e.admin = orig.admin; } catch { /* sin datos de SHI */ }
          await guardarEstado(e);
        }
        if (!e) {
          let sinEjemplos = false;
          try { sinEjemplos = localStorage.getItem('ret.sinEjemplos') === '1'; } catch { /* sin almacenamiento */ }
          e = configNube() || sinEjemplos ? estadoVacio() : estadoConEjemplos();
          await guardarEstado(e);
        }
        estado = e;
        try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch { /* opcional */ }
        sincronizarAlAbrir(); // en segundo plano: la app abre aunque GitHub tarde
      })().finally(() => { iniciando = null; });
    }
    await iniciando;
  }

  // ── Guardado en GitHub (repositorio privado) ──
  // Cada cambio se guarda primero en el navegador y enseguida se sube como un
  // archivo JSON a un repositorio privado. Cada subida queda como un "commit",
  // así que el repositorio guarda también el historial de versiones.

  const archivoNube = () => `${EMPRESAS_SISTEMA[empresaActual].prefijo}datos/retenciones.json`;

  class ErrorSinEmpresa extends Error { constructor() { super('Tu usuario no tiene acceso a ninguna empresa. Pedile al administrador que te habilite.'); this.sinEmpresa = true; } }
  function usarEmpresa(id) {
    empresaActual = id;
    CLAVE = EMPRESAS_SISTEMA[id].registro;
    try { localStorage.setItem(CLAVE_EMPRESA, id); } catch { /* sin almacenamiento */ }
  }
  // En la web, el servidor dice a qué empresas puede entrar cada correo. En la compu (sin servidor) se ven las dos.
  async function empresasPermitidas() {
    const s = await servidor();
    if (!s || !Array.isArray(s.empresas)) return Object.keys(EMPRESAS_SISTEMA);
    return Object.keys(EMPRESAS_SISTEMA).filter((k) => s.empresas.includes(k));
  }
  async function empresaSistema() {
    const disponibles = await empresasPermitidas();
    const id = disponibles.includes(empresaActual) ? empresaActual : disponibles[0] || null;
    return { id, nombre: id ? EMPRESAS_SISTEMA[id].nombre : '', disponibles: disponibles.map((k) => ({ id: k, nombre: EMPRESAS_SISTEMA[k].nombre })) };
  }
  // Cambiar de empresa: se sube lo pendiente de la actual y se carga la otra desde cero (no queda nada de la anterior en memoria).
  async function cambiarEmpresa(id) {
    if (!EMPRESAS_SISTEMA[id]) throw new ErrorValidacion('Esa empresa no existe.');
    if (!(await empresasPermitidas()).includes(id)) throw new ErrorValidacion('No tenés acceso a esa empresa.', 403);
    if (iniciando) await iniciando.catch(() => {});
    clearTimeout(temporizadorSubida);
    if (subiendo) await subiendo;
    if (estado && estado.pendienteNube && configNube()) await subirAhora();
    usarEmpresa(id);
    estado = null; shaNube = null; ultimaLectura = null;
    await iniciar();
    return empresaSistema();
  }
  // Accesos por correo (solo el administrador de Google, en la web).
  async function pedirAccesos(metodo, cuerpo) {
    let r;
    try { r = await fetch('/auth/accesos', { method: metodo, cache: 'no-store', headers: cuerpo ? { 'Content-Type': 'application/json' } : {}, body: cuerpo ? JSON.stringify(cuerpo) : undefined }); }
    catch { throw new ErrorValidacion('No hay conexión con el servidor.'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ErrorValidacion(j.error || `El servidor respondió ${r.status}.`, r.status);
    return j;
  }
  // Copia empresas, colaboradores y entidades de otra empresa del sistema a la actual (solo lo que falte).
  // Se lee lo último guardado en GitHub; si no hay GitHub, lo guardado en este navegador.
  async function copiarCatalogos(origen) {
    await iniciar();
    const o = EMPRESAS_SISTEMA[origen];
    if (!o || origen === empresaActual) throw new ErrorValidacion('Elegí otra empresa para copiar.');
    if (!(await empresasPermitidas()).includes(origen)) throw new ErrorValidacion(`No tenés acceso a ${o.nombre}.`, 403);
    await exigirAdmin('copiar datos de otra empresa');
    let datos = null;
    const c = configNube();
    if (c) {
      const res = await github(c, 'GET', `/repos/${c.repo}/contents/${o.prefijo}datos/retenciones.json`, null, 'application/vnd.github.raw+json').catch((err) => { throw new ErrorValidacion(err.message); });
      if (res.ok) datos = JSON.parse(await res.text());
      else if (res.status !== 404) throw new ErrorValidacion(`GitHub respondió ${res.status}.`);
    }
    if (!datos) datos = await descifrar(await leerRegistro(o.registro)).catch(() => null);
    if (!datos || !Array.isArray(datos.colaboradores)) throw new ErrorValidacion(`No encontré datos de ${o.nombre}.`);
    if (datos.ejemplos) throw new ErrorValidacion(`${o.nombre} solo tiene datos de ejemplo.`);
    const nombreActual = EMPRESAS_SISTEMA[empresaActual].nombre;
    registroPendiente = { accion: 'Datos copiados de otra empresa', detalle: `Empresas, colaboradores y entidades de ${o.nombre}` };
    return modificar((e) => {
      const res = { empresas: 0, colaboradores: 0, entidades: 0, origen: o.nombre, destino: nombreActual };
      if (e.ejemplos) { e.colaboradores = []; e.entidades = []; e.empresas = []; e.retenciones = []; e.descuentos = []; e.ejemplos = false; }
      for (const x of datos.empresas || []) {
        if (!x || !x.nombre || e.empresas.some((y) => mismoNombre(y.nombre, x.nombre))) continue;
        e.empresas.push({ id: e.sig++, nombre: String(x.nombre) }); res.empresas += 1;
      }
      const cis = new Set(e.colaboradores.map((y) => y.cedula));
      for (const x of datos.colaboradores || []) {
        if (!x || !x.cedula || cis.has(x.cedula)) continue;
        e.colaboradores.push({ id: e.sig++, cedula: String(x.cedula), nombre: String(x.nombre || '') }); cis.add(x.cedula); res.colaboradores += 1;
      }
      for (const x of datos.entidades || []) {
        if (!x || !x.nombre || !TIPOS_ENTIDAD.includes(x.tipo) || e.entidades.some((y) => mismoNombre(y.nombre, x.nombre))) continue;
        const { id, ...resto } = x;
        e.entidades.push({ ...structuredClone(resto), id: e.sig++ }); res.entidades += 1;
      }
      return res;
    });
  }
  const leerAccesos = () => pedirAccesos('GET');
  const guardarAccesos = (datos) => pedirAccesos('POST', datos);
  let shaNube = null;
  let estadoNube = { estado: 'apagado', mensaje: '' };
  let subiendo = null;
  let temporizadorSubida = null;

  // La clave de GitHub se guarda cifrada con la contraseña (registro 'nube').
  let nubeCfg = null;
  function configNube() { return nubeCfg; }
  async function guardarConfigNube(c) {
    nubeCfg = c;
    await guardarRegistro('nube', c ? await cifrar(c) : null);
  }
  function avisarNube(nuevo) {
    estadoNube = { ...nuevo, repo: (configNube() || {}).repo || '', pendiente: Boolean(estado && estado.pendienteNube) };
    try { window.dispatchEvent(new CustomEvent('nube-estado', { detail: estadoNube })); } catch { /* sin eventos */ }
  }

  function aBase64(texto) {
    const bytes = new TextEncoder().encode(texto);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function deBase64(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }

  const REPO_DATOS = 'brunoperez1988/sistema-retenciones-datos';

  class ErrorNube extends Error {
    constructor(mensaje, status = 0) { super(mensaje); this.status = status; }
  }

  // Versión publicada en la web: la clave de GitHub vive en el servidor (Vercel) y los pedidos pasan por /gh/.
  // Solo funciona después de ingresar con Google con una cuenta de la empresa.
  const SERVIDOR = 'servidor';
  let servidorCache;
  async function servidor() {
    if (servidorCache !== undefined) return servidorCache;
    try {
      if (!/^https?:$/.test(location.protocol)) throw new Error('archivo local');
      const r = await fetch('/auth/yo', { cache: 'no-store' });
      servidorCache = r.ok && (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
    } catch { servidorCache = null; }
    return servidorCache;
  }

  async function github(config, metodo, ruta, cuerpo, accept = 'application/vnd.github+json', extra = {}) {
    let res;
    const viaServidor = config.token === SERVIDOR;
    try {
      res = await fetch(viaServidor ? `/gh${ruta}` : `https://api.github.com${ruta}`, {
        method: metodo,
        headers: { ...(viaServidor ? {} : { Authorization: `Bearer ${config.token}` }), Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...extra },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new ErrorNube('No hay conexión con GitHub.');
    }
    if (viaServidor && res.status === 401 && !(res.headers.get('x-github-request-id'))) throw new ErrorNube('Tu sesión venció. Recargá la página e ingresá de nuevo con Google.', 401);
    if (res.status === 401) throw new ErrorNube('La clave de GitHub no es válida o venció.', 401);
    if (res.status === 403) throw new ErrorNube('La clave no tiene permiso sobre ese repositorio (revisá que tenga "Contents: Read and write").', 403);
    return res;
  }

  const rutaArchivo = (c) => `/repos/${c.repo}/contents/${archivoNube()}`;

  // Devuelve { datos, sha } del archivo en GitHub, o null si todavía no existe.
  // Si el archivo no cambió desde la última lectura, GitHub responde 304 sin mandarlo de nuevo (rápido y no gasta el límite).
  let ultimaLectura = null; // { repo, etag, valor }
  async function leerNube(c) {
    const previa = ultimaLectura && ultimaLectura.repo === c.repo && ultimaLectura.archivo === archivoNube() ? ultimaLectura : null;
    const res = await github(c, 'GET', rutaArchivo(c), null, undefined, previa ? { 'If-None-Match': previa.etag } : {});
    if (res.status === 304 && previa) return structuredClone(previa.valor);
    if (res.status === 404) return null;
    if (!res.ok) throw new ErrorNube(`GitHub respondió ${res.status}.`, res.status);
    const etag = res.headers.get('ETag');
    const info = await res.json();
    let texto = info.content ? deBase64(info.content) : '';
    if (!texto && info.size > 0) {
      const raw = await github(c, 'GET', `${rutaArchivo(c)}?t=${Date.now()}`, null, 'application/vnd.github.raw+json');
      texto = await raw.text();
    }
    const valor = { datos: JSON.parse(texto), sha: info.sha };
    ultimaLectura = etag ? { repo: c.repo, archivo: archivoNube(), etag, valor: structuredClone(valor) } : null;
    return valor;
  }

  function paraNube(e) {
    return JSON.stringify({ sistema: 'Sistema de Retenciones', ...datosNube(e) }, null, 1);
  }

  async function subirAhora() {
    const c = configNube();
    if (!c || !estado || !estado.pendienteNube) return;
    const enviado = estado;
    avisarNube({ estado: 'subiendo', mensaje: 'Guardando en GitHub…' });
    try {
      let datos = datosNube(enviado);
      let mensajeFusion = '';
      const cuerpo = (sha) => ({ message: `Datos ${EMPRESAS_SISTEMA[empresaActual].nombre} actualizados ${datos.modificado || ahora()}${usuarioActual ? ` por ${usuarioActual}` : ''}`, content: aBase64(paraNube(datos)), ...(sha ? { sha } : {}) });
      let res = await github(c, 'PUT', rutaArchivo(c), cuerpo(shaNube));
      if (res.status === 409 || res.status === 422) {
        // Otra persona guardó antes: se juntan sus cambios con los de acá antes de subir.
        const actual = await leerNube(c);
        shaNube = actual ? actual.sha : null;
        if (actual) {
          const remoto = datosNube(validarEstado(actual.datos, { tolerante: true }));
          const f = fusionar(enviado.baseNube, datos, remoto);
          datos = { ...f.datos, modificado: ahora() };
          mensajeFusion = textoFusion(f.conflictos);
        }
        res = await github(c, 'PUT', rutaArchivo(c), cuerpo(shaNube));
      }
      if (!res.ok) throw new ErrorNube(`GitHub respondió ${res.status}.`, res.status);
      shaNube = (await res.json()).content.sha;
      // Si mientras se subía hubo más cambios acá, se juntan con lo subido y quedan pendientes.
      const actualLocal = estado;
      let nuevo;
      if (actualLocal === enviado || !actualLocal.pendienteNube) nuevo = { ...structuredClone(datos), pendienteNube: false };
      else nuevo = { ...fusionar(datosNube(enviado), datosNube(actualLocal), datos).datos, pendienteNube: true };
      nuevo.ultimoRespaldo = actualLocal.ultimoRespaldo;
      nuevo.baseNube = structuredClone(datos);
      await guardarEstado(nuevo);
      estado = nuevo;
      if (nuevo.pendienteNube) programarSubida();
      avisarNube({ estado: 'ok', mensaje: 'Guardado en GitHub' });
      if (mensajeFusion) avisarCambiosAjenos(mensajeFusion);
    } catch (err) {
      avisarNube({ estado: 'error', mensaje: err instanceof ErrorNube ? err.message : 'No se pudo guardar en GitHub.' });
    }
  }

  // Sube los cambios pendientes (agrupa cambios seguidos en una sola subida).
  function programarSubida(espera = 800) {
    if (!configNube()) return;
    clearTimeout(temporizadorSubida);
    temporizadorSubida = setTimeout(async () => {
      if (subiendo) await subiendo;
      subiendo = subirAhora().finally(() => { subiendo = null; });
    }, espera);
  }

  // Al abrir (y cada tanto): si otra persona guardó en GitHub, se traen sus cambios y se juntan con los de acá.
  async function sincronizarAlAbrir(silencioso = false) {
    const c = configNube();
    if (!c) { avisarNube({ estado: 'apagado', mensaje: '' }); return; }
    if (!silencioso) avisarNube({ estado: 'subiendo', mensaje: 'Revisando GitHub…' });
    try {
      const leido = await leerNube(c);
      if (!estado) return;
      shaNube = leido ? leido.sha : null;
      if (!leido) {
        await modificarSinMarca((e) => { e.pendienteNube = true; });
        programarSubida(0);
        return;
      }
      const remoto = datosNube(validarEstado(leido.datos, { tolerante: true }));
      const base = estado.baseNube || null;
      const pendiente = Boolean(estado.pendienteNube);
      const remotoCambio = base ? (remoto.modificado || '') !== (base.modificado || '') : (remoto.modificado || '') !== (estado.modificado || '');
      if (!remotoCambio) {
        if (!base) await modificarSinMarca((e) => { e.baseNube = structuredClone(remoto); });
        if (pendiente) programarSubida(0); else avisarNube({ estado: 'ok', mensaje: 'Guardado en GitHub' });
        return;
      }
      if (!pendiente && (base || !estado.modificado || (remoto.modificado || '') > estado.modificado)) {
        // Nada pendiente acá: se usa la versión de GitHub tal cual.
        const nuevo = { ...structuredClone(remoto), ultimoRespaldo: estado.ultimoRespaldo, pendienteNube: false, baseNube: structuredClone(remoto) };
        await guardarEstado(nuevo);
        estado = nuevo;
        avisarNube({ estado: 'ok', mensaje: 'Guardado en GitHub' });
        avisarCambiosAjenos('');
        return;
      }
      // Hay cambios acá y en GitHub: se juntan y se suben.
      const f = fusionar(base, datosNube(estado), remoto);
      const nuevo = { ...f.datos, modificado: ahora(), ultimoRespaldo: estado.ultimoRespaldo, pendienteNube: true, baseNube: structuredClone(remoto) };
      await guardarEstado(nuevo);
      estado = nuevo;
      programarSubida(0);
      avisarCambiosAjenos(textoFusion(f.conflictos));
    } catch (err) {
      if (!silencioso) avisarNube({ estado: 'error', mensaje: err instanceof ErrorNube ? err.message : 'No se pudo leer GitHub.' });
    }
  }

  // ── Juntar cambios de dos computadoras ──
  // base: lo último que esta computadora vio en GitHub; local: lo de acá; remoto: lo que hay ahora en GitHub.
  // Cada registro se compara por su id: gana el lado que lo cambió; si cambiaron los dos, queda el de acá.
  const COLECCIONES = ['entidades', 'colaboradores', 'empresas', 'retenciones', 'descuentos', 'cierres', 'pagos'];
  const REFERENCIAS = ['colaborador_id', 'entidad_id', 'empresa_id', 'retencion_id', 'origen_id'];
  const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // Dos registros con el mismo número son el mismo si coinciden en lo que los identifica (aunque después se haya editado uno).
  function mismoRegistro(a, b) {
    if (!a || !b) return false;
    if (igual(a, b)) return true;
    if (a.creado_en || b.creado_en) return a.creado_en === b.creado_en;
    if (a.registrado_en || b.registrado_en) return a.registrado_en === b.registrado_en;
    if (a.cedula || b.cedula) return a.cedula === b.cedula;
    if (a.mes || b.mes) return a.mes === b.mes && a.entidad_id === b.entidad_id;
    return Boolean(a.nombre) && a.nombre === b.nombre;
  }

  function datosNube(e) {
    const { ultimoRespaldo, pendienteNube, baseNube, sistema, empresa_sistema, ...resto } = e;
    return resto;
  }

  function fusionar(base, local, remoto) {
    local = structuredClone(local);
    let conflictos = 0;
    const idsDe = (e) => new Set(COLECCIONES.flatMap((c) => (e[c] || []).map((x) => x.id)));
    if (base) {
      // Dos personas pudieron crear cosas con el mismo número: las nuevas de acá se renumeran.
      const idsBase = idsDe(base);
      const idsRem = idsDe(remoto);
      let sig = Math.max(local.sig || 1, remoto.sig || 1, ...idsRem, ...idsDe(local)) + 1;
      const cambio = new Map();
      // Si en GitHub ya está el mismo registro (por ejemplo, una subida que llegó pero cuya respuesta se perdió),
      // no es algo nuevo de otra persona: se deja con su número para no duplicarlo.
      const remPorId = new Map(COLECCIONES.flatMap((c) => (remoto[c] || []).map((x) => [x.id, x])));
      for (const c of COLECCIONES) for (const x of local[c] || []) {
        if (!idsBase.has(x.id) && idsRem.has(x.id) && !mismoRegistro(x, remPorId.get(x.id))) cambio.set(x.id, sig++);
      }
      if (cambio.size) {
        for (const c of COLECCIONES) for (const x of local[c] || []) {
          if (cambio.has(x.id)) x.id = cambio.get(x.id);
          for (const r of REFERENCIAS) if (x[r] != null && cambio.has(x[r])) x[r] = cambio.get(x[r]);
        }
        local.sig = sig;
      }
    }
    const res = { ...remoto };
    const fuentes = {};
    for (const c of COLECCIONES) {
      const B = new Map(((base && base[c]) || []).map((x) => [x.id, x]));
      const L = new Map((local[c] || []).map((x) => [x.id, x]));
      const R = new Map((remoto[c] || []).map((x) => [x.id, x]));
      fuentes[c] = [L, R, B];
      const salida = [];
      for (const [id, r] of R) {
        const l = L.get(id);
        const b = B.get(id);
        if (l) {
          if (!b) salida.push(l);
          else if (igual(l, b)) salida.push(r);
          else if (igual(r, b)) salida.push(l);
          else { if (!igual(l, r)) conflictos += 1; salida.push(l); }
        } else if (!b) salida.push(r);
        else if (!igual(r, b)) { conflictos += 1; salida.push(r); } // se borró acá pero allá lo cambiaron
      }
      for (const [id, l] of L) {
        if (R.has(id)) continue;
        const b = B.get(id);
        if (!b) salida.push(l);
        else if (!igual(l, b)) { conflictos += 1; salida.push(l); } // se borró allá pero acá lo cambiaron
      }
      res[c] = salida;
    }
    // Historial: se suman los registros de los dos lados.
    const hist = new Map();
    for (const h of [...(remoto.historial || []), ...(local.historial || [])]) if (h && h.k && !hist.has(h.k)) hist.set(h.k, h);
    res.historial = [...hist.values()].sort((a, b) => a.fecha.localeCompare(b.fecha)).slice(-MAX_HISTORIAL);
    // Lo que quedó apuntando a algo borrado se recupera de donde esté (o se descarta si no está en ningún lado).
    const recuperar = (c, id) => {
      if (res[c].some((x) => x.id === id)) return true;
      for (const M of fuentes[c]) if (M.has(id)) { res[c].push(M.get(id)); return true; }
      return false;
    };
    res.descuentos = res.descuentos.filter((d) => recuperar('retenciones', d.retencion_id) && recuperar('empresas', d.empresa_id));
    res.retenciones = res.retenciones.filter((r) => recuperar('colaboradores', r.colaborador_id) && recuperar('entidades', r.entidad_id));
    const ids = idsDe(res);
    res.descuentos = res.descuentos.filter((d) => ids.has(d.retencion_id));
    res.sig = Math.max(local.sig || 1, remoto.sig || 1, ...ids) + 1;
    res.ejemplos = Boolean(local.ejemplos && remoto.ejemplos);
    // Clave de administrador: si se cambió acá, queda la de acá; si no, la de GitHub.
    res.admin = !igual(local.admin, base && base.admin) ? local.admin : remoto.admin;
    if (!res.admin) delete res.admin;
    // Perfiles de usuario: misma regla.
    res.perfiles = !igual(local.perfiles, base && base.perfiles) ? local.perfiles : remoto.perfiles;
    if (!res.perfiles) delete res.perfiles;
    return { datos: res, conflictos };
  }

  function textoFusion(conflictos) {
    return conflictos
      ? `Otra persona cambió los mismos datos al mismo tiempo (${conflictos} ${conflictos === 1 ? 'registro' : 'registros'}): quedó tu versión. Revisalo en Reportes → Historial de cambios.`
      : 'Se sumaron los cambios que hizo otra persona.';
  }

  function avisarCambiosAjenos(mensaje) {
    try { window.dispatchEvent(new CustomEvent('datos-actualizados', { detail: { mensaje } })); } catch { /* sin eventos */ }
  }

  // Conecta un repositorio. modo: 'traer' usa los datos de GitHub; 'subir' sube los de este navegador.
  async function conectarNube(repo, token, modo) {
    repo = String(repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
    token = String(token || '').trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new ErrorValidacion('Escribí el repositorio como usuario/nombre, por ejemplo brunoperez1988/sistema-retenciones-datos.');
    if (!token && (await servidor())?.github) token = SERVIDOR;
    if (!token) throw new ErrorValidacion('Pegá la clave (token) de GitHub.');
    const c = { repo, token };
    const res = await github(c, 'GET', `/repos/${repo}`).catch((e) => { throw new ErrorValidacion(e.message); });
    if (res.status === 404) throw new ErrorValidacion('No encontré ese repositorio, o la clave no tiene acceso a él.');
    if (!res.ok) throw new ErrorValidacion(`GitHub respondió ${res.status}.`);
    const info = await res.json();
    if (!info.private) throw new ErrorValidacion('Ese repositorio es PÚBLICO: cualquiera vería las cédulas y los juicios. Usá un repositorio privado.');
    if (info.permissions && info.permissions.push === false) throw new ErrorValidacion('La clave no tiene permiso para escribir en ese repositorio.');
    const remoto = await leerNube(c).catch((e) => { throw new ErrorValidacion(e.message); });
    if (remoto && modo === undefined) return { pregunta: true, empresas: (remoto.datos.empresas || []).length, retenciones: (remoto.datos.retenciones || []).length, descuentos: (remoto.datos.descuentos || []).length, modificado: remoto.datos.modificado || '' };
    await guardarConfigNube(c);
    shaNube = remoto ? remoto.sha : null;
    if (remoto && modo === 'traer') {
      const nuevo = datosNube(validarEstado(remoto.datos, { tolerante: true }));
      nuevo.baseNube = structuredClone(nuevo);
      nuevo.ultimoRespaldo = estado.ultimoRespaldo;
      nuevo.pendienteNube = false;
      await guardarEstado(nuevo);
      estado = nuevo;
      avisarNube({ estado: 'ok', mensaje: 'Guardado en GitHub' });
    } else {
      await modificarSinMarca((e) => { e.pendienteNube = true; });
      if (subiendo) await subiendo;
      await subirAhora();
      if (estadoNube.estado === 'error') {
        await guardarConfigNube(null);
        throw new ErrorValidacion(estadoNube.mensaje);
      }
    }
    return { conectado: true };
  }

  // Cambia la clave (token) de GitHub de esta computadora, sin tocar los datos. Se prueba antes de guardarla.
  async function cambiarClaveNube(token) {
    token = String(token || '').trim();
    if (!nubeCfg) throw new ErrorValidacion('Esta computadora no está conectada a GitHub.');
    if (!token) throw new ErrorValidacion('Pegá la clave nueva (token) de GitHub.');
    const c = { repo: nubeCfg.repo, token };
    const res = await github(c, 'GET', `/repos/${c.repo}`).catch((e) => { throw new ErrorValidacion(e.message); });
    if (res.status === 404) throw new ErrorValidacion('Esa clave no tiene acceso al repositorio de datos.');
    if (!res.ok) throw new ErrorValidacion(`GitHub respondió ${res.status}.`);
    const info = await res.json();
    if (info.permissions && info.permissions.push === false) throw new ErrorValidacion('La clave no tiene permiso para escribir en el repositorio.');
    await guardarConfigNube(c);
    if (estado.pendienteNube) { if (subiendo) await subiendo; await subirAhora(); }
    return { ok: true };
  }

  async function desconectarNube() {
    await guardarConfigNube(null);
    shaNube = null;
    avisarNube({ estado: 'apagado', mensaje: '' });
  }

  // Si se vuelve a la pestaña, se suben pendientes o se traen cambios de otra computadora.
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !estado || !configNube() || subiendo) return;
      if (estado.pendienteNube) programarSubida(0); else sincronizarAlAbrir(true);
    });
    setInterval(() => {
      if (document.visibilityState !== 'visible' || !estado || !llave || !configNube() || subiendo || estado.pendienteNube) return;
      sincronizarAlAbrir(true);
    }, 10000);
  } catch { /* sin documento */ }

  const ahora = () => {
    const d = new Date();
    const dos = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
  };

  // Aplica un cambio sobre una copia; solo si se guarda bien reemplaza el estado.
  const MAX_HISTORIAL = 3000;
  let registroPendiente = null; // lo que se anota en el historial con el próximo cambio

  // Cada anotación guarda el usuario, el correo de Google (en la versión web) y, si corresponde, la retención.
  function entradaHistorial(accion, detalle, extra = {}) {
    const correo = (servidorCache && servidorCache.email) || '';
    const h = { k: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, fecha: ahora(), usuario: usuarioActual || '', accion, detalle: detalle || '' };
    if (correo) h.correo = String(correo).toLowerCase();
    if (extra.ret_id) h.ret_id = Number(extra.ret_id);
    return h;
  }

  async function modificar(fn) {
    const copia = structuredClone(estado);
    const resultado = fn(copia);
    copia.modificado = ahora();
    if (registroPendiente) {
      const r = registroPendiente;
      registroPendiente = null;
      let detalle = '';
      let retId = null;
      try { detalle = typeof r.detalle === 'function' ? r.detalle(resultado, copia) : r.detalle; } catch { /* sin detalle */ }
      try { retId = typeof r.ret === 'function' ? r.ret(resultado, copia) : r.ret; } catch { /* sin retención */ }
      copia.historial = [...(copia.historial || []), entradaHistorial(r.accion, detalle, { ret_id: retId })].slice(-MAX_HISTORIAL);
    }
    if (configNube()) copia.pendienteNube = true;
    await guardarEstado(copia);
    estado = copia;
    programarSubida();
    return resultado;
  }

  // ── Validaciones (las mismas que la versión con servidor) ──

  function texto(valor, campo, { obligatorio = true, max = 200 } = {}) {
    const v = String(valor ?? '').trim().replace(/\s+/g, ' ');
    if (obligatorio && !v) throw new ErrorValidacion(`Falta completar: ${campo}.`);
    if (v.length > max) throw new ErrorValidacion(`${campo}: máximo ${max} caracteres.`);
    return v;
  }
  // "20% del nominal" → { porcentaje: 20, base: 'nominal' }
  function leerRegla(regla) {
    const t = String(regla || '');
    const m = t.match(/(\d+(?:[.,]\d+)?)\s*%/);
    const base = /nominal/i.test(t) ? 'nominal' : /l[ií]quido/i.test(t) ? 'liquido' : null;
    return { porcentaje: m ? Number(m[1].replace(',', '.')) : null, base };
  }
  // Deja la regla escrita siempre igual; un porcentaje tiene que decir si es sobre el nominal o el líquido.
  function reglaCanonica(regla, { exigirBase = true } = {}) {
    const t = texto(regla, 'regla', { obligatorio: false, max: 60 });
    const { porcentaje, base } = leerRegla(t);
    if (porcentaje == null) return t;
    if (!(porcentaje > 0 && porcentaje <= 100)) throw new ErrorValidacion('El porcentaje tiene que estar entre 0 y 100.');
    if (!base) {
      if (exigirBase) throw new ErrorValidacion(`Indicá si el ${String(porcentaje).replace('.', ',')}% es sobre el sueldo nominal o sobre el líquido.`);
      return t;
    }
    return `${String(porcentaje).replace('.', ',')}% ${base === 'nominal' ? 'Nominal' : 'Líquido'}`;
  }

  const MEDIOS_COBRO = ['Depósito en cuenta bancaria', 'Mi Dinero', 'Prex', 'Abitab', 'RedPagos', 'Giro', 'Efectivo', 'Otro'];
  // Documento, medio de cobro y cuenta del beneficiario (solo judiciales; todo opcional).
  function datosBeneficiario(datos) {
    const medio = texto(datos.beneficiario_cobro, 'medio de cobro', { obligatorio: false, max: 40 });
    if (medio && !MEDIOS_COBRO.includes(medio)) throw new ErrorValidacion('Elegí un medio de cobro de la lista.');
    return {
      beneficiario_doc: texto(datos.beneficiario_doc, 'documento del beneficiario', { obligatorio: false, max: 20 }).replace(/[.\-\s]/g, ''),
      beneficiario_cobro: medio,
      beneficiario_cuenta: texto(datos.beneficiario_cuenta, 'cuenta / detalle de cobro', { obligatorio: false, max: 120 }),
    };
  }

  function entero(valor, campo) {
    const n = Number(valor);
    if (!Number.isInteger(n) || n <= 0) throw new ErrorValidacion(`Elegí ${campo}.`);
    return n;
  }
  function importe(valor, campo = 'el importe') {
    const n = Number(valor);
    if (!Number.isInteger(n) || n <= 0) throw new ErrorValidacion(`Ingresá ${campo} mayor a cero.`);
    if (n > 10000000000) throw new ErrorValidacion('El importe es demasiado alto.');
    return n;
  }
  function periodo(valor) {
    const v = String(valor ?? '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) throw new ErrorValidacion('Elegí un período (mes) válido.');
    return v;
  }
  function fecha(valor) {
    const v = String(valor ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00'))) throw new ErrorValidacion('Ingresá una fecha válida.');
    return v;
  }
  function cedula(valor) {
    const v = String(valor ?? '').replace(/[.\-\s]/g, '');
    if (!/^\d{6,8}$/.test(v)) throw new ErrorValidacion('La cédula debe tener entre 6 y 8 dígitos (con dígito verificador).');
    const cuerpo = v.slice(0, -1).padStart(7, '0');
    const pesos = [2, 9, 8, 7, 6, 3, 4];
    const suma = pesos.reduce((acc, p, i) => acc + p * Number(cuerpo[i]), 0);
    if ((10 - (suma % 10)) % 10 !== Number(v.at(-1))) throw new ErrorValidacion('La cédula no es válida: revisá el dígito verificador.');
    return v;
  }
  const mismoNombre = (a, b) => a.localeCompare(b, 'es', { sensitivity: 'accent' }) === 0;
  const porNombre = (a, b) => a.nombre.localeCompare(b.nombre, 'es');

  // ── Consultas ──

  const descontadoDe = (e, retId) => e.descuentos.reduce((a, d) => a + (d.retencion_id === retId ? d.importe : 0), 0);

  function catalogos() {
    return {
      entidades: [...estado.entidades].sort(porNombre).map((x) => ({ ...x, pasa_saldo: pasaSaldo(x) })),
      colaboradores: [...estado.colaboradores].sort(porNombre),
      empresas: [...estado.empresas].sort(porNombre),
      tiposDescuento: TIPOS_DESCUENTO,
      mes_trabajo: mesDeTrabajo(),
    };
  }

  function listarEntidades() {
    return catalogos().entidades.map((x) => ({ ...x, retenciones: estado.retenciones.filter((r) => r.entidad_id === x.id).length }));
  }
  function listarColaboradores() {
    return catalogos().colaboradores.map((c) => {
      const rs = estado.retenciones.filter((r) => r.colaborador_id === c.id);
      return { ...c, retenciones: rs.length, total: rs.reduce((a, r) => a + (r.importe_total || 0), 0), descontado: rs.reduce((a, r) => a + descontadoDe(estado, r.id), 0) };
    });
  }
  function listarEmpresas() {
    return catalogos().empresas.map((em) => {
      const ds = estado.descuentos.filter((d) => d.empresa_id === em.id);
      return { ...em, descuentos: ds.length, retenido: ds.reduce((a, d) => a + d.importe, 0) };
    });
  }

  function normalizar(s) { return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  function filtrarTexto(filas, q, campos) {
    const termino = normalizar(q).trim();
    if (!termino) return filas;
    const partes = termino.split(/\s+/);
    const termCi = termino.replace(/[.\-\s]/g, '');
    return filas.filter((x) => {
      const heno = normalizar(campos(x).join(' | '));
      return partes.every((p) => heno.includes(p)) || (termCi && /^\d+$/.test(termCi) && heno.includes(termCi));
    });
  }

  // Qué pasa con cada entidad de un mes al otro:
  // - judiciales: se pueden repetir todos los meses y el saldo pendiente pasa al mes siguiente;
  // - "Otros descuentos" (adelantos o ajustes de sueldo pagados de más): no se repite, pero lo que falta pasa al mes siguiente hasta quedar en 0;
  // - el resto de las comerciales: se cargan cada mes, sin repetir ni pasar saldo.
  const TIPOS_ENTIDAD = ['judicial', 'comercial', 'otros'];
  const sePuedeRepetir = (ent) => Boolean(ent && ent.tipo === 'judicial');
  // Ningún saldo pasa solo al mes siguiente: lo que faltó descontar de Otros descuentos se carga en la planilla del mes nuevo,
  // las cooperativas se cargan mes a mes y las judiciales se copian cada mes como nuevas.
  const pasaSaldo = () => false;

  function repiteActiva(r) {
    const t = r.mensual ? r : r.origen_id ? estado.retenciones.find((x) => x.id === r.origen_id) : null;
    if (!sePuedeRepetir(estado.entidades.find((x) => x.id === r.entidad_id))) return false;
    return Boolean(t && !t.baja && (!t.hasta || t.hasta > mesDeHoy()));
  }

  // A qué mes de trabajo corresponde un descuento: al de la retención, salvo que ese mes ya estuviera cerrado cuando
  // se cargó el descuento (entonces va al primer mes que estaba abierto). Así lo descontado se cuenta una sola vez.
  function mesImputado(d, r) {
    const cierres = estado.cierres || [];
    const cuando = d.creado_en || '';
    let m = r.periodo;
    while (cierres.some((c) => c.mes === m && c.fecha <= cuando)) m = mesSiguiente(m);
    return m;
  }

  function listarRetenciones(f = {}) {
    const ent = new Map(estado.entidades.map((x) => [x.id, x]));
    const col = new Map(estado.colaboradores.map((x) => [x.id, x]));
    const emp = new Map(estado.empresas.map((x) => [x.id, x]));
    const per = f.periodo ? periodo(f.periodo) : null;
    const tdesc = TIPOS_DESCUENTO.includes(f.tipo_descuento) ? f.tipo_descuento : null;
    const empresaId = f.empresa_id ? Number(f.empresa_id) : null;
    const filtraDescuentos = Boolean(tdesc || empresaId);

    let filas = estado.retenciones
      // Con con_saldo, también entran las de meses anteriores que todavía tienen saldo (pasan al mes siguiente hasta quedar en 0).
      .filter((r) => !per || r.periodo === per || (f.con_saldo && r.periodo < per))
      .filter((r) => !TIPOS_ENTIDAD.includes(f.tipo) || ent.get(r.entidad_id).tipo === f.tipo)
      .filter((r) => !f.colaborador_id || r.colaborador_id === Number(f.colaborador_id))
      .filter((r) => !f.entidad_id || r.entidad_id === Number(f.entidad_id))
      .map((r) => {
        const c = col.get(r.colaborador_id);
        const e = ent.get(r.entidad_id);
        const todos = estado.descuentos.filter((d) => d.retencion_id === r.id);
        const fil = todos.filter((d) => (!tdesc || d.tipo === tdesc) && (!empresaId || d.empresa_id === empresaId));
        const real = todos.reduce((a, d) => a + d.importe, 0);
        const filtrado = fil.reduce((a, d) => a + d.importe, 0);
        // Lo descontado antes del mes pedido: sirve para saber con qué saldo entró a ese mes.
        const antes = per ? todos.filter((d) => mesImputado(d, r) < per).reduce((a, d) => a + d.importe, 0) : 0;
        return {
          ...r,
          colaborador_id: c.id, cedula: c.cedula, colaborador: c.nombre,
          entidad_id: e.id, entidad: e.nombre, tipo: e.tipo,
          descontado_real: real, descontado_antes: antes, cantidad_descuentos: todos.length, descontado_filtrado: filtrado,
          empresas: [...new Set(fil.map((d) => emp.get(d.empresa_id).nombre))].join(', '),
          descontado: filtraDescuentos ? filtrado : real,
          regla: reglaCanonica(r.regla, { exigirBase: false }),
          ...leerRegla(r.regla),
          // Las de porcentaje sin importe no tienen tope: se carga lo que se logró descontar en cada empresa.
          sin_tope: r.importe_total == null && leerRegla(r.regla).porcentaje != null,
          a_definir: r.importe_total == null && leerRegla(r.regla).porcentaje == null,
          pendiente: r.importe_total == null ? null : r.importe_total - real,
          completa: r.importe_total != null && real >= r.importe_total,
          arrastre: Boolean(per && r.periodo < per),
          pasa_saldo: pasaSaldo(e),
          repite: repiteActiva(r),
          _hayFiltrados: fil.length > 0,
        };
      })
      // Las de meses anteriores entran si llegaron a este mes con saldo, aunque en este mes se hayan terminado de descontar
      // (si no, al completarse desaparecían del mes y lo retenido no se sumaba).
      .filter((x) => !x.arrastre || (x.pasa_saldo && (x.a_definir || x.importe_total - x.descontado_antes > 0)) || (x.tope && x.importe_total - x.descontado_antes > 0))
      .filter((x) => !filtraDescuentos || x._hayFiltrados)
      .sort((a, b) => b.periodo.localeCompare(a.periodo) || a.colaborador.localeCompare(b.colaborador, 'es') || a.entidad.localeCompare(b.entidad, 'es') || a.id - b.id);
    filas.forEach((x) => delete x._hayFiltrados);
    return filtrarTexto(filas, f.q, (x) => [x.colaborador, x.cedula, x.entidad, x.concepto, x.beneficiario, x.beneficiario_doc, x.expediente]);
  }

  function listarDescuentos(f = {}) {
    const rets = new Map(listarRetenciones().map((r) => [r.id, r]));
    const emp = new Map(estado.empresas.map((x) => [x.id, x]));
    const mes = f.mes ? periodo(f.mes) : null;
    // Saldo luego de cada descuento (orden por fecha e id).
    const acumulado = new Map();
    const saldoDespues = new Map();
    [...estado.descuentos].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id).forEach((d) => {
      const suma = (acumulado.get(d.retencion_id) || 0) + d.importe;
      acumulado.set(d.retencion_id, suma);
      const tot = rets.get(d.retencion_id).importe_total;
      saldoDespues.set(d.id, tot == null ? null : tot - suma);
    });
    const filas = estado.descuentos
      .filter((d) => !mes || d.fecha.slice(0, 7) === mes)
      .filter((d) => !f.periodo || (rets.get(d.retencion_id) || {}).periodo === periodo(f.periodo))
      .filter((d) => !TIPOS_DESCUENTO.includes(f.tipo_descuento) || d.tipo === f.tipo_descuento)
      .filter((d) => !f.empresa_id || d.empresa_id === Number(f.empresa_id))
      .filter((d) => !f.retencion_id || d.retencion_id === Number(f.retencion_id))
      .filter((d) => !f.tipo_retencion || (rets.get(d.retencion_id) || {}).tipo === f.tipo_retencion)
      .filter((d) => !f.entidad_id || (rets.get(d.retencion_id) || {}).entidad_id === Number(f.entidad_id))
      .filter((d) => !f.colaborador_id || (rets.get(d.retencion_id) || {}).colaborador_id === Number(f.colaborador_id))
      .map((d) => {
        const r = rets.get(d.retencion_id);
        return {
          ...d, empresa: emp.get(d.empresa_id).nombre,
          periodo: r.periodo, importe_total: r.importe_total, concepto: r.concepto, beneficiario: r.beneficiario,
          cedula: r.cedula, colaborador: r.colaborador, entidad: r.entidad, tipo_entidad: r.tipo,
          saldo_despues: saldoDespues.get(d.id), saldo_actual: r.pendiente,
        };
      })
      .sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
    return filtrarTexto(filas, f.q, (x) => [x.colaborador, x.cedula, x.entidad, x.concepto, x.beneficiario, x.empresa]);
  }

  // Mes de trabajo: el más viejo que tiene retenciones cargadas a mano y todavía no se cerró (sin pasar el mes de hoy).
  // Si no queda ninguno abierto, el mes siguiente al último cierre. Los meses posteriores no se habilitan hasta cerrarlo:
  // no se crean las copias de las retenciones fijas ni se pueden cargar retenciones de esos meses.
  function mesDeTrabajoDe(e) {
    const hoyMes = mesDeHoy();
    const cerrados = (e.cierres || []).map((x) => x.mes);
    const abiertos = [...new Set(e.retenciones.filter((r) => !r.origen_id).map((r) => r.periodo))].filter((m) => m <= hoyMes && !cerrados.includes(m)).sort();
    if (abiertos[0]) return abiertos[0];
    const ultimo = cerrados.sort().pop();
    return ultimo && mesSiguiente(ultimo) < hoyMes ? mesSiguiente(ultimo) : hoyMes;
  }
  const mesDeTrabajo = () => mesDeTrabajoDe(estado);
  function exigirMesHabilitado(mes) {
    const trabajo = mesDeTrabajo();
    if (mes > trabajo) throw new ErrorValidacion(`Todavía se está trabajando ${nombreMesTxt(trabajo)}. Cuando lo cierres desde el Panel, se habilita ${nombreMesTxt(mesSiguiente(trabajo))}.`, 409);
    return mes;
  }

  function panel(mes) {
    // Un mes posterior al de trabajo todavía no está habilitado: no se le pasan los saldos del mes anterior.
    const noHabilitado = periodo(mes) > mesDeTrabajo();
    const filas = listarRetenciones({ periodo: periodo(mes), con_saldo: true }).filter((x) => !noHabilitado || !x.arrastre);
    // De lo que viene de meses anteriores cuenta solo el saldo con que entró a este mes.
    const previo = new Map(filas.filter((x) => x.arrastre).map((x) => [x.id, x.descontado_antes]));
    // Las deudas con porcentaje no suman al pactado del mes: se retiene el porcentaje, igual que las de porcentaje.
    const conImporte = filas.filter((x) => !x.tope);
    const saldoAnterior = conImporte.filter((x) => x.arrastre).reduce((a, x) => a + (x.importe_total || 0) - previo.get(x.id), 0);
    const pactado = conImporte.reduce((a, x) => a + (x.importe_total || 0) - (previo.get(x.id) || 0), 0);
    const retenido = filas.reduce((a, x) => a + x.descontado_real - (previo.get(x.id) || 0), 0);
    const cierre = cierreDe(mes);
    return { periodo: mes, cierre, no_habilitado: noHabilitado ? mesDeTrabajo() : null, avisos: avisosDelMes(mes, filas), sinTope: filas.filter((x) => x.sin_tope || x.tope).length, aDefinir: filas.filter((x) => x.a_definir).length, ordenes: filas.length, arrastradas: conImporte.filter((x) => x.arrastre).length, saldoAnterior, completas: filas.filter((x) => x.completa).length, pactado, retenido, disponible: pactado - (retenido - filas.filter((x) => x.sin_tope).reduce((a, x) => a + x.descontado_real, 0) - filas.filter((x) => x.tope).reduce((a, x) => a + x.descontado_real - x.descontado_antes, 0)), retenciones: filas };
  }

  function reporteAbonar(f) {
    const agrupar = f.agrupar === 'entidad' ? 'entidad' : 'beneficiario';
    const grupos = new Map();
    for (const x of listarRetenciones(f).filter((r) => r.descontado > 0)) {
      const clave = agrupar === 'entidad' ? x.entidad : (x.beneficiario || x.entidad);
      if (!grupos.has(clave)) grupos.set(clave, { grupo: clave, tipos: new Set(), ordenes: 0, abonar: 0, pendiente: 0, detalle: [] });
      const g = grupos.get(clave);
      g.tipos.add(x.tipo); g.ordenes += 1; g.abonar += x.descontado; g.pendiente += x.pendiente; g.detalle.push(x);
    }
    const lista = [...grupos.values()].map(({ tipos, ...g }) => ({ ...g, tipo: [...tipos].join(' / ') })).sort((a, b) => a.grupo.localeCompare(b.grupo, 'es'));
    return { agrupar, grupos: lista, total: lista.reduce((a, g) => a + g.abonar, 0) };
  }

  // ── Pagos a las entidades ──
  // Por cada entidad, lo que se descontó en el mes y hay que abonarle. Se registra el número de transferencia,
  // la fecha y el comprobante (que se guarda en el mismo repositorio privado de GitHub, en comprobantes/AAAA-MM/).

  const TIPOS_COMPROBANTE = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  const MAX_COMPROBANTE = 10 * 1024 * 1024;

  // Las judiciales se pagan por persona: se eligen las que se depositan y cada pago guarda sus "items"
  // (retención + mes de origen). En Pagos de cada mes se ve solo lo de ese mes (Bruno, 10/12/2026): lo judicial que quedó
  // sin depositar se paga eligiendo su mes, y lo que falta por no tener beneficiario se sigue en Reportes → "Sin beneficiario".
  const PASA_SALDO_JUDICIAL = false;
  const sinBeneficiario = (x) => !String(x.beneficiario || '').trim() || x.beneficiario === 'A completar';

  function itemsDelMes(mes) {
    const crudas = new Map(estado.retenciones.map((r) => [r.id, r]));
    const suma = new Map();
    for (const d of estado.descuentos) {
      const r = crudas.get(d.retencion_id);
      if (r && mesImputado(d, r) === mes) suma.set(r.id, (suma.get(r.id) || 0) + d.importe);
    }
    if (!suma.size) return [];
    const items = [];
    for (const x of listarRetenciones().filter((y) => suma.has(y.id))) {
      const importe = suma.get(x.id);
      if (importe <= 0) continue;
      const judicial = x.tipo === 'judicial';
      items.push({ retencion_id: x.id, mes_origen: mes, entidad_id: x.entidad_id, colaborador: x.colaborador, cedula: x.cedula, periodo: x.periodo, importe,
        beneficiario: judicial ? (x.beneficiario === 'A completar' ? '' : x.beneficiario || '') : '', beneficiario_doc: x.beneficiario_doc || '',
        sin_beneficiario: judicial && sinBeneficiario(x),
        ...(judicial && !sinBeneficiario(x) ? cobroBeneficiario(x) : { banco: '', cuenta: '' }) });
    }
    return items;
  }

  // Qué pago cubre cada item ("retención|mes de origen"). Un pago viejo sin items cubre todo lo de su entidad en su mes.
  function mapaPagados() {
    const mapa = new Map();
    for (const p of estado.pagos || []) for (const it of p.items || []) mapa.set(`${it.retencion_id}|${it.mes_origen}`, p);
    return mapa;
  }

  function listarPagos(f = {}) {
    const mes = periodo(f.periodo || mesDeTrabajo());
    const ents = new Map(estado.entidades.map((x) => [x.id, x]));
    const pagados = mapaPagados();
    const pagosSinItems = (estado.pagos || []).filter((p) => !p.items);
    let items = itemsDelMes(mes);
    if (PASA_SALDO_JUDICIAL) {
      // Saldos judiciales de meses anteriores ya cerrados que todavía no se depositaron.
      const meses = (estado.cierres || []).map((c) => c.mes).filter((m) => m < mes).sort();
      for (const m of meses) {
        items = items.concat(itemsDelMes(m).filter((it) => ents.get(it.entidad_id).tipo === 'judicial' && !pagados.has(`${it.retencion_id}|${m}`)
          && !pagosSinItems.some((p) => p.mes === m && p.entidad_id === it.entidad_id)));
      }
    }
    const grupos = new Map();
    const grupo = (ent) => {
      if (!grupos.has(ent.id)) grupos.set(ent.id, { entidad_id: ent.id, entidad: ent.nombre, tipo: ent.tipo, importe: 0, pagado: 0, detalle: [], pago: null, pagos: [] });
      return grupos.get(ent.id);
    };
    for (const it of items) {
      const g = grupo(ents.get(it.entidad_id));
      const p = pagados.get(`${it.retencion_id}|${it.mes_origen}`) || pagosSinItems.find((y) => y.mes === it.mes_origen && y.entidad_id === it.entidad_id) || null;
      const pagoItem = p && p.items ? p.items.find((y) => y.retencion_id === it.retencion_id && y.mes_origen === it.mes_origen) : null;
      g.importe += it.importe;
      g.detalle.push({ ...it, de_otro_mes: it.mes_origen !== mes, pago: p ? { id: p.id, mes: p.mes, transferencia: p.transferencia, fecha_pago: p.fecha_pago, importe: pagoItem ? pagoItem.importe : null } : null });
    }
    for (const p of (estado.pagos || []).filter((y) => y.mes === mes)) {
      const ent = ents.get(p.entidad_id);
      if (!ent) continue;
      const g = grupo(ent);
      g.pagos.push(p);
      if (ent.tipo !== 'judicial') g.pago = p;
    }
    for (const g of grupos.values()) {
      g.pagado = g.tipo === 'judicial'
        ? g.detalle.filter((x) => x.pago).reduce((a, x) => a + (x.pago.importe ?? x.importe), 0)
        : (g.pago ? g.pago.importe : 0);
      g.pendiente = g.tipo === 'judicial' ? g.detalle.filter((x) => !x.pago).reduce((a, x) => a + x.importe, 0) : (g.pago ? 0 : g.importe);
      g.sin_beneficiario = g.detalle.filter((x) => x.sin_beneficiario && !x.pago).length;
      g.detalle.sort((a, b) => a.mes_origen.localeCompare(b.mes_origen) || a.colaborador.localeCompare(b.colaborador, 'es'));
    }
    const lista = [...grupos.values()].sort((a, b) => a.entidad.localeCompare(b.entidad, 'es'));
    return { mes, mes_trabajo: mesDeTrabajo(), grupos: lista,
      total: lista.reduce((a, g) => a + g.importe, 0), pagado: lista.reduce((a, g) => a + g.pagado, 0), pendiente: lista.reduce((a, g) => a + g.pendiente, 0) };
  }

  // Judiciales retenidas que no se depositaron porque falta el beneficiario, de todos los meses.
  function judicialesSinBeneficiario(f = {}) {
    const crudas = new Map(estado.retenciones.map((r) => [r.id, r]));
    const ents = new Map(estado.entidades.map((x) => [x.id, x]));
    const pagados = mapaPagados();
    const pagosSinItems = (estado.pagos || []).filter((p) => !p.items);
    const meses = new Set();
    for (const d of estado.descuentos) {
      const r = crudas.get(d.retencion_id);
      if (r && (ents.get(r.entidad_id) || {}).tipo === 'judicial') meses.add(mesImputado(d, r));
    }
    const info = new Map(listarRetenciones().map((r) => [r.id, r]));
    const q = normalizar(f.q || '');
    const filas = [];
    for (const m of [...meses].sort()) {
      for (const it of itemsDelMes(m)) {
        if (!it.sin_beneficiario || pagados.has(`${it.retencion_id}|${m}`) || pagosSinItems.some((p) => p.mes === m && p.entidad_id === it.entidad_id)) continue;
        const r = info.get(it.retencion_id) || {};
        const fila = { ...it, entidad: r.entidad || '', regla: r.regla || '', concepto: r.concepto || '', expediente: r.expediente || '' };
        if (q && !normalizar(`${fila.colaborador} ${fila.cedula} ${fila.entidad} ${fila.concepto} ${fila.expediente}`).includes(q)) continue;
        filas.push(fila);
      }
    }
    return filas.sort((a, b) => a.mes_origen.localeCompare(b.mes_origen) || a.colaborador.localeCompare(b.colaborador, 'es'));
  }

  function reporteSinBeneficiario(f = {}) {
    const filas = judicialesSinBeneficiario(f);
    return { filas, total: filas.reduce((a, x) => a + x.importe, 0) };
  }

  function armarSinBeneficiario(f) {
    const rep = reporteSinBeneficiario(f);
    const columnas = [
      { titulo: 'Mes retenido', ancho: 13 }, { titulo: 'Cédula', ancho: 12 }, { titulo: 'Colaborador', ancho: 30 }, { titulo: 'Entidad', ancho: 26 },
      { titulo: 'Regla', ancho: 16 }, { titulo: 'Concepto', ancho: 22 }, { titulo: 'Expediente / Juzgado', ancho: 22 }, { titulo: 'Retenido sin depositar', tipo: 'moneda', ancho: 18 },
    ];
    const cuerpo = rep.filas.map((x) => [nombreMesTxt(x.mes_origen), x.cedula, x.colaborador, x.entidad, x.regla, x.concepto, x.expediente, x.importe]);
    cuerpo.push({ negrita: true, celdas: ['TOTAL', '', `${rep.filas.length} ${rep.filas.length === 1 ? 'retención' : 'retenciones'}`, '', '', '', '', rep.total] });
    return { columnas, filas: cuerpo, titulo: 'Judiciales sin depositar por falta de beneficiario', hoja: 'Sin beneficiario' };
  }

  // Entidades del mes que todavía no tienen el pago registrado, o cuyo importe cambió después de pagar.
  // ANDA se puede cerrar con el pago registrado aunque el importe no coincida; las demás aceptan hasta $ 10 de diferencia.
  function pagosPendientes(mes) {
    // Las judiciales no frenan el cierre: lo que no se depositó se paga desde Pagos de su mes.
    // "Otros descuentos" tampoco: se puede registrar el pago, pero no hace falta para cerrar.
    const DIFERENCIA_ACEPTADA = 1000; // $ 10,00 en centésimos
    const cuadra = (g) => normalizar(g.entidad) === 'anda' || Math.abs(g.pago.importe - g.importe) <= DIFERENCIA_ACEPTADA;
    return listarPagos({ periodo: mes }).grupos.filter((g) => g.tipo === 'comercial' && g.importe > 0 && (!g.pago || !cuadra(g)));
  }

  function nombreArchivoSeguro(n) {
    return String(n || 'comprobante').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-80) || 'comprobante';
  }

  // Un pago puede tener varios comprobantes. Los pagos viejos tenían uno solo en "comprobante".
  const comprobantesDe = (p) => p.comprobantes || (p.comprobante ? [p.comprobante] : []);
  const MAX_COMPROBANTES_POR_VEZ = 10;
  function archivosDe(datos) {
    const lista = Array.isArray(datos.archivos) ? datos.archivos.filter(Boolean) : datos.archivo ? [datos.archivo] : [];
    if (lista.length > MAX_COMPROBANTES_POR_VEZ) throw new ErrorValidacion(`Podés adjuntar hasta ${MAX_COMPROBANTES_POR_VEZ} comprobantes por vez.`);
    return lista;
  }
  async function subirComprobantes(mes, archivos, etiqueta) {
    const subidos = [];
    for (const a of archivos) subidos.push(await subirComprobante(mes, a, etiqueta));
    return subidos;
  }

  async function subirComprobante(mes, archivo, etiqueta) {
    const c = configNube();
    if (!c) throw new ErrorValidacion('Para adjuntar comprobantes tenés que tener conectado GitHub (en Respaldo).');
    const tipo = String(archivo.tipo || '');
    if (!TIPOS_COMPROBANTE[tipo]) throw new ErrorValidacion('El comprobante tiene que ser un PDF o una imagen (JPG, PNG o WEBP).');
    const b64 = String(archivo.base64 || '').replace(/^data:[^,]*,/, '');
    const tamano = Math.floor((b64.length * 3) / 4);
    if (!tamano) throw new ErrorValidacion('El archivo del comprobante está vacío.');
    if (tamano > MAX_COMPROBANTE) throw new ErrorValidacion('El comprobante es muy grande: el máximo es 10 MB.');
    const ruta = `${EMPRESAS_SISTEMA[empresaActual].prefijo}comprobantes/${mes}/${Date.now()}-${nombreArchivoSeguro(archivo.nombre)}`;
    let res;
    try {
      res = await github(c, 'PUT', `/repos/${c.repo}/contents/${ruta.split('/').map(encodeURIComponent).join('/')}`, { message: `Comprobante de pago: ${etiqueta}`, content: b64 });
    } catch (err) {
      throw new ErrorValidacion(`No se pudo subir el comprobante a GitHub: ${err.message}`);
    }
    if (!res.ok) throw new ErrorValidacion(`No se pudo subir el comprobante a GitHub (respondió ${res.status}). Probá de nuevo.`);
    return { ruta, nombre: String(archivo.nombre || 'comprobante').slice(0, 120), tipo, tamano };
  }

  async function registrarPago(datos) {
    const mes = periodo(datos.mes);
    const entidad_id = entero(datos.entidad_id, 'la entidad');
    const g = listarPagos({ periodo: mes }).grupos.find((x) => x.entidad_id === entidad_id);
    if (!g || !g.importe) throw new ErrorValidacion('Esa entidad no tiene nada para abonar en el mes.');
    let items;
    if (g.tipo === 'judicial') {
      const pedidos = Array.isArray(datos.items) ? datos.items : [];
      if (!pedidos.length) throw new ErrorValidacion('Marcá a quiénes se les deposita.');
      items = pedidos.map((q) => {
        const x = g.detalle.find((y) => y.retencion_id === Number(q.retencion_id) && y.mes_origen === String(q.mes_origen));
        if (!x) throw new ErrorValidacion('Una de las personas marcadas ya no tiene importe para pagar. Actualizá la página.');
        if (x.pago) throw new ErrorValidacion(`A ${x.colaborador} ya se le registró el pago.`, 409);
        if (x.sin_beneficiario) throw new ErrorValidacion(`No se le puede depositar a ${x.colaborador}: falta completar el beneficiario.`);
        return { retencion_id: x.retencion_id, mes_origen: x.mes_origen, importe: x.importe };
      });
    } else {
      if (g.pago) throw new ErrorValidacion('El pago de esa entidad ya está registrado. Si hay que corregirlo, anulalo y registralo de nuevo.', 409);
      items = g.detalle.map((x) => ({ retencion_id: x.retencion_id, mes_origen: x.mes_origen, importe: x.importe }));
    }
    const importeTotal = items.reduce((a, x) => a + x.importe, 0);
    const transferencia = texto(datos.transferencia, 'número de transferencia', { max: 60 });
    const fecha_pago = fecha(datos.fecha_pago);
    const archivos = archivosDe(datos);
    const comprobantes = await subirComprobantes(mes, archivos, `${g.entidad} · ${nombreMesTxt(mes)}`);
    return modificar((e) => {
      const id = e.sig++;
      e.pagos = [...(e.pagos || []), { id, mes, entidad_id, importe: importeTotal, retenciones: items.length, items, transferencia, fecha_pago, comprobantes,
        registrado_por: usuarioActual || '', registrado_en: ahora() }];
      return { id };
    });
  }

  async function adjuntarComprobante(id, datos) {
    const n = Number(id);
    const p = (estado.pagos || []).find((x) => x.id === n);
    if (!p) throw new ErrorValidacion('El pago no existe.', 404);
    const archivos = archivosDe(datos);
    if (!archivos.length) throw new ErrorValidacion('Elegí el archivo del comprobante.');
    const nuevos = await subirComprobantes(p.mes, archivos, `${nombreEnt(p.entidad_id)} · ${nombreMesTxt(p.mes)}`);
    // Se suman a los que ya tenía: no se reemplaza ninguno.
    return modificar((e) => {
      const x = e.pagos.find((y) => y.id === n);
      x.comprobantes = [...comprobantesDe(x), ...nuevos]; delete x.comprobante;
      return { ok: true, agregados: nuevos.length };
    });
  }

  // Quita un comprobante subido por error. El archivo queda guardado en GitHub, como al anular un pago.
  function quitarComprobante(id, n) {
    const pid = Number(id); const i = Number(n);
    const p = (estado.pagos || []).find((x) => x.id === pid);
    if (!p) throw new ErrorValidacion('El pago no existe.', 404);
    if (!comprobantesDe(p)[i]) throw new ErrorValidacion('Ese comprobante ya no está.', 404);
    return modificar((e) => {
      const x = e.pagos.find((y) => y.id === pid);
      x.comprobantes = comprobantesDe(x).filter((_, k) => k !== i); delete x.comprobante;
      return { ok: true };
    });
  }

  function anularPago(id) {
    const n = Number(id);
    if (!(estado.pagos || []).some((x) => x.id === n)) throw new ErrorValidacion('El pago no existe.', 404);
    // El archivo del comprobante queda guardado en GitHub; el pago deja de figurar.
    return modificar((e) => { e.pagos = e.pagos.filter((x) => x.id !== n); return { ok: true }; });
  }

  async function verComprobante(id, n = 0) {
    const p = (estado.pagos || []).find((x) => x.id === Number(id));
    const comp = p && comprobantesDe(p)[Number(n)];
    if (!comp) throw new ErrorValidacion('Ese pago no tiene ese comprobante.', 404);
    const c = configNube();
    if (!c) throw new ErrorValidacion('Para ver el comprobante tenés que tener conectado GitHub (en Respaldo).');
    let res;
    try { res = await github(c, 'GET', `/repos/${c.repo}/contents/${comp.ruta.split('/').map(encodeURIComponent).join('/')}`, null, 'application/vnd.github.raw'); }
    catch (err) { throw new ErrorValidacion(`No se pudo traer el comprobante: ${err.message}`); }
    if (!res.ok) throw new ErrorValidacion(`No se pudo traer el comprobante (GitHub respondió ${res.status}).`);
    return { nombre: comp.nombre, tipo: comp.tipo, blob: new Blob([await res.arrayBuffer()], { type: comp.tipo }) };
  }

  // ── Cierre de mes ──
  // Un mes cerrado no deja cargar, cambiar ni borrar retenciones o descuentos de ese mes. Se puede reabrir.

  const nombreMesTxt = (m) => { const [a, x] = m.split('-').map(Number); return `${['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'][x - 1]} de ${a}`; };
  const cierreDe = (m) => (estado.cierres || []).find((x) => x.mes === m) || null;

  function exigirAbierto(mes, que) {
    if (cierreDe(mes)) throw new ErrorValidacion(`No se puede ${que}: ${nombreMesTxt(mes)} está cerrado. Si hace falta, reabrilo desde el Panel.`, 409);
    return mes;
  }

  function cerrarMes(datos) {
    const mes = periodo(datos.mes);
    if (cierreDe(mes)) throw new ErrorValidacion(`${nombreMesTxt(mes)} ya está cerrado.`, 409);
    const sinPagar = pagosPendientes(mes);
    if (sinPagar.length) {
      throw new ErrorValidacion(`No se puede cerrar ${nombreMesTxt(mes)}: falta registrar el pago de ${sinPagar.map((g) => g.pago ? `${g.entidad} (se pagó ${pesosTxt(g.pago.importe)} y da ${pesosTxt(g.importe)}: más de $ 10 de diferencia)` : g.entidad).join(', ')}. Revisalo en la pestaña Pagos.`, 409);
    }
    // Otros descuentos que no se terminaron de descontar: el saldo se carga solo como retención nueva del mes siguiente.
    // Desde noviembre 2026: los saldos de octubre ya se cargaron a mano en noviembre.
    const conSaldo = mes < '2026-11' ? [] : listarRetenciones({ periodo: mes, tipo: 'otros' }).filter((r) => r.importe_total != null && r.pendiente > 0);
    return modificar((e) => {
      e.cierres = [...(e.cierres || []), { id: e.sig++, mes, cerrado_por: usuarioActual || '', fecha: ahora() }];
      const sig = mesSiguiente(mes);
      let saldos = 0;
      for (const r of conSaldo) {
        if (e.retenciones.some((x) => x.saldo_de === r.id)) continue;
        const orig = e.retenciones.find((x) => x.id === r.id);
        e.retenciones.push({ id: e.sig++, colaborador_id: orig.colaborador_id, entidad_id: orig.entidad_id, periodo: sig, regla: '',
          importe_total: r.pendiente, concepto: [orig.concepto, `saldo de ${nombreMesTxt(mes)}`].filter(Boolean).join(' · '), expediente: orig.expediente || '',
          cargado_por: 'Automática (saldo del mes anterior)', creado_en: ahora(), saldo_de: orig.id });
        saldos += 1;
      }
      return { ok: true, mes, saldos };
    });
  }

  function reabrirMes(mes) {
    mes = periodo(mes);
    if (!cierreDe(mes)) throw new ErrorValidacion(`${nombreMesTxt(mes)} no está cerrado.`, 404);
    return modificar((e) => {
      e.cierres = e.cierres.filter((x) => x.mes !== mes);
      // Los saldos que se pasaron solos al cerrar se quitan (si todavía no tienen descuentos); se vuelven a pasar al cerrar de nuevo.
      const deEsteMes = new Set(e.retenciones.filter((r) => r.periodo === mes).map((r) => r.id));
      e.retenciones = e.retenciones.filter((r) => !(r.saldo_de && deEsteMes.has(r.saldo_de) && !e.descuentos.some((d) => d.retencion_id === r.id)));
      return { ok: true, mes };
    });
  }

  // ── Avisos del Panel: lo que está pendiente de revisar ──

  const pesosTxt = (c) => `$ ${(c / 100).toLocaleString('es-UY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const mayuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);

  function avisosDelMes(mes, filas) {
    const avisos = [];
    const item = (x, sub) => ({ id: x.id, texto: `${x.colaborador} · ${x.entidad}`, sub: sub || `CI ${x.cedula}` });
    const conDescuentoEnMes = new Set(estado.descuentos.filter((d) => d.fecha.slice(0, 7) === mes).map((d) => d.retencion_id));
    const agregar = (clave, nivel, titulo, ayuda, items) => { if (items.length) avisos.push({ clave, nivel, titulo, ayuda, cantidad: items.length, items }); };

    const [a, x] = mes.split('-').map(Number);
    const anterior = x === 1 ? `${a - 1}-12` : `${a}-${String(x - 1).padStart(2, '0')}`;
    if (!cierreDe(anterior) && estado.retenciones.some((r) => r.periodo === anterior)) {
      avisos.push({ clave: 'cierre', nivel: 'alerta', titulo: `${mayuscula(nombreMesTxt(anterior))} no está cerrado`, ayuda: 'Cuando esté todo cargado, cerralo para que nadie lo cambie por error.', cantidad: 0, items: [], mes: anterior });
    }
    agregar('pagos', 'alerta', 'Pagos sin registrar', 'El mes no se puede cerrar hasta registrar todos los pagos en la pestaña Pagos.',
      pagosPendientes(mes).map((g) => ({ id: g.entidad_id, texto: g.entidad, sub: g.pago ? `Se pagó ${pesosTxt(g.pago.importe)} y ahora da ${pesosTxt(g.importe)}` : `Falta pagar ${pesosTxt(g.importe)}` })));
    agregar('beneficiario', 'alerta', 'Judiciales sin datos del beneficiario', 'Completá el beneficiario para poder pagarle.',
      filas.filter((r) => r.tipo === 'judicial' && (!r.beneficiario || r.beneficiario === 'A completar')).map((r) => item(r)));
    agregar('a-definir', 'alerta', 'Importe a definir', 'Tienen una regla (por ejemplo BPC) pero falta el importe en pesos.',
      filas.filter((r) => r.a_definir).map((r) => item(r, `CI ${r.cedula} · ${r.regla || 'sin regla'}`)));
    agregar('sin-descuento', 'info', 'Sin ningún descuento este mes', 'Retenciones que todavía no tienen descuentos cargados en el mes.',
      filas.filter((r) => !r.completa && !r.a_definir && !conDescuentoEnMes.has(r.id)).map((r) => item(r, r.sin_tope ? `CI ${r.cedula} · ${r.regla || 'porcentaje'}` : `CI ${r.cedula}`)));
    agregar('otros-arrastre', 'info', 'Otros descuentos que vienen de meses anteriores', 'Adelantos o ajustes que todavía no se terminaron de descontar.',
      filas.filter((r) => r.arrastre && r.tipo === 'otros').map((r) => item(r, `Desde ${nombreMesTxt(r.periodo)} · falta ${pesosTxt(r.pendiente)}`)));
    // Vencimientos: lo que termina este mes o el mes que viene, para avisar con tiempo al colaborador o a sueldos.
    const siguiente = mesSiguiente(mes);
    const plantilla = (r) => (r.mensual ? r : r.origen_id ? estado.retenciones.find((t) => t.id === r.origen_id) : null);
    const terminaEste = [];
    const terminaSiguiente = [];
    for (const r of filas) {
      const t = plantilla(r);
      if (r.tipo === 'judicial' && t && t.mensual && !t.baja && t.hasta) {
        if (t.hasta === mes) terminaEste.push(item(r, `CI ${r.cedula} · última cuota`));
        else if (t.hasta === siguiente) terminaSiguiente.push(item(r, `CI ${r.cedula} · la última cuota es en ${nombreMesTxt(siguiente)}`));
      }
      if (r.tope && r.importe_total != null) {
        const enMes = r.descontado_real - r.descontado_antes;
        if (r.completa && r.descontado_antes < r.importe_total) terminaEste.push(item(r, `CI ${r.cedula} · deuda cancelada (${pesosTxt(r.importe_total)})`));
        else if (!r.completa && enMes > 0 && r.pendiente <= enMes) terminaSiguiente.push(item(r, `CI ${r.cedula} · le falta ${pesosTxt(r.pendiente)} (este mes se retuvo ${pesosTxt(enMes)})`));
      }
    }
    agregar('termina-este', 'info', 'Terminan este mes', 'Es la última vez que se retienen: desde el mes que viene ya no aparecen. Si corresponde, avisale a sueldos para que deje de descontarlas.', terminaEste);
    agregar('termina-siguiente', 'info', 'Terminan el mes que viene', 'Les queda una sola cuota o un saldo chico. Sirve para avisarle con tiempo al colaborador o a sueldos.', terminaSiguiente);
    agregar('excedido', 'error', 'Se descontó más que el total', 'Puede pasar si dos personas cargaron el mismo descuento a la vez. Revisá y borrá el que sobra.',
      listarRetenciones().filter((r) => r.importe_total != null && r.descontado_real > r.importe_total).map((r) => item(r, `CI ${r.cedula} · ${nombreMesTxt(r.periodo)} · ${pesosTxt(r.descontado_real - r.importe_total)} de más`)));
    return avisos;
  }

  // ── Historial de cambios ──

  // Qué tipo de cambio es cada anotación, para filtrar: cargó, editó, borró, descuentos, pagos u otros.
  const TIPOS_CAMBIO = { alta: 'Cargó', edicion: 'Editó', borrado: 'Borró', descuento: 'Descuentos', pago: 'Pagos', otro: 'Otros' };
  function tipoCambio(accion) {
    const a = String(accion || '');
    if (/eliminad|anulad|quitad|borrad/i.test(a)) return 'borrado';
    if (/^descuento/i.test(a)) return 'descuento';
    if (/pago|comprobante/i.test(a)) return 'pago';
    if (/^alta|importaci|copiad/i.test(a)) return 'alta';
    if (/editad|definido|dejó de repetirse/i.test(a)) return 'edicion';
    return 'otro';
  }
  // Las anotaciones de antes no tenían la retención: se reconocen por el texto (colaborador · entidad · mes).
  const ACCIONES_RETENCION = /retenci|importe definido|beneficiario editado|dejó de repetirse|^descuento/i;
  function esDeRetencion(h, r, texto) {
    if (h.ret_id != null) return h.ret_id === r.id;
    return ACCIONES_RETENCION.test(h.accion || '') && Boolean(texto) && (h.detalle === texto || String(h.detalle || '').startsWith(`${texto} · `));
  }
  function filtrarHistorial(f = {}) {
    let filas = [...(estado.historial || [])].reverse();
    if (f.usuario) filas = filas.filter((h) => normalizar(h.correo || h.usuario) === normalizar(f.usuario) || normalizar(h.usuario) === normalizar(f.usuario));
    if (f.tipo && TIPOS_CAMBIO[f.tipo]) filas = filas.filter((h) => tipoCambio(h.accion) === f.tipo);
    if (f.desde) filas = filas.filter((h) => String(h.fecha).slice(0, 10) >= f.desde);
    if (f.hasta) filas = filas.filter((h) => String(h.fecha).slice(0, 10) <= f.hasta);
    if (f.retencion_id) {
      const r = estado.retenciones.find((x) => x.id === Number(f.retencion_id));
      const id = Number(f.retencion_id);
      // Si la retención ya se borró, igual se encuentran sus anotaciones por el número.
      const texto = r ? descRet(r) : '';
      filas = filas.filter((h) => (r ? esDeRetencion(h, r, texto) : h.ret_id === id));
    }
    return filtrarTexto(filas, f.q, (h) => [h.usuario, h.correo, h.accion, h.detalle, h.fecha]);
  }
  function listarHistorial(f = {}) {
    // En el historial de una retención no hace falta repetir de quién es y de qué mes.
    const r = f.retencion_id ? estado.retenciones.find((x) => x.id === Number(f.retencion_id)) : null;
    const prefijo = r ? `${descRet(r)} · ` : null;
    const filas = filtrarHistorial(f).map((h) => ({ ...h, tipo: tipoCambio(h.accion), ...(prefijo && String(h.detalle || '').startsWith(prefijo) ? { detalle: h.detalle.slice(prefijo.length) } : {}) }));
    const quien = new Map();
    for (const h of estado.historial || []) { const k = h.correo || h.usuario; if (k && !quien.has(normalizar(k))) quien.set(normalizar(k), k); }
    return { usuarios: [...quien.values()].sort((a, b) => a.localeCompare(b, 'es')), tipos: TIPOS_CAMBIO, total: filas.length, filas: filas.slice(0, 500) };
  }
  function armarHistorial(f) {
    const filas = filtrarHistorial(f);
    const columnas = [{ titulo: 'Fecha', ancho: 12 }, { titulo: 'Hora', ancho: 8 }, { titulo: 'Usuario', ancho: 22 }, { titulo: 'Correo', ancho: 28 }, { titulo: 'Tipo', ancho: 12 }, { titulo: 'Qué hizo', ancho: 26 }, { titulo: 'Detalle', ancho: 90 }];
    const cuerpo = filas.map((h) => [fechaTxt(String(h.fecha).slice(0, 10)), String(h.fecha).slice(11, 16), h.usuario || '', h.correo || '', TIPOS_CAMBIO[tipoCambio(h.accion)], h.accion, h.detalle || '']);
    const partes = [];
    if (f.usuario) partes.push(`Usuario: ${f.usuario}`);
    if (f.tipo && TIPOS_CAMBIO[f.tipo]) partes.push(`Tipo: ${TIPOS_CAMBIO[f.tipo]}`);
    if (f.desde) partes.push(`Desde ${fechaTxt(f.desde)}`);
    if (f.hasta) partes.push(`Hasta ${fechaTxt(f.hasta)}`);
    if (f.q) partes.push(`Búsqueda: ${f.q}`);
    return { columnas, filas: cuerpo, titulo: `Historial de cambios · ${EMPRESAS_SISTEMA[empresaActual].nombre}`, hoja: 'Historial', subtitulo: `${partes.join(' · ') || 'Todos los cambios'} · ${filas.length} ${filas.length === 1 ? 'cambio' : 'cambios'} · Generado el ${new Date().toLocaleString('es-UY')}` };
  }

  const nombreCol = (id) => (estado.colaboradores.find((x) => x.id === Number(id)) || {}).nombre || '';
  const nombreEnt = (id) => (estado.entidades.find((x) => x.id === Number(id)) || {}).nombre || '';
  const descRet = (r) => (r ? `${nombreCol(r.colaborador_id)} · ${nombreEnt(r.entidad_id)} · ${nombreMesTxt(r.periodo)}` : '');
  const fechaTxt = (f) => String(f || '').split('-').reverse().join('/');

  // Qué se anota en el historial para cada operación (se arma antes de hacerla, para tener los nombres).
  function describir(metodo, ruta, c) {
    let m;
    const ret = (id) => estado.retenciones.find((r) => r.id === Number(id));
    if (metodo === 'POST') {
      if (ruta === '/api/entidades') return { accion: 'Alta de entidad', detalle: String(c.nombre || '').trim() };
      if (ruta === '/api/colaboradores') return { accion: 'Alta de colaborador', detalle: `${String(c.nombre || '').trim()} · CI ${String(c.cedula || '').replace(/\D/g, '')}` };
      if (ruta === '/api/empresas') return { accion: 'Alta de empresa', detalle: String(c.nombre || '').trim() };
      if (ruta === '/api/retenciones') {
        return { accion: 'Alta de retención', ret: (res) => res.id, detalle: (res, e) => { const r = e.retenciones.find((x) => x.id === res.id); return `${descRet(r)} · ${r.importe_total != null ? pesosTxt(r.importe_total) : r.regla}`; } };
      }
      if (ruta === '/api/descuentos') {
        return { accion: 'Descuento registrado', ret: (res, e) => (e.descuentos.find((x) => x.id === res.id) || {}).retencion_id, detalle: (res, e) => { const d = e.descuentos.find((x) => x.id === res.id); return `${descRet(ret(d.retencion_id))} · ${pesosTxt(d.importe)} · ${d.tipo} · ${(e.empresas.find((x) => x.id === d.empresa_id) || {}).nombre || ''} · ${fechaTxt(d.fecha)}`; } };
      }
      if (ruta === '/api/importar') {
        return { accion: 'Importación de archivo', detalle: (res) => [res.retenciones ? `${res.retenciones} retenciones` : '', res.colaboradores ? `${res.colaboradores} colaboradores` : '', res.empresas ? `${res.empresas} empresas` : ''].filter(Boolean).join(', ') || 'Sin datos nuevos' };
      }
      if (ruta === '/api/importar-planilla' && c.aplicar) {
        return { accion: 'Importación de planilla', detalle: (res) => `${c.periodo ? nombreMesTxt(periodo(c.periodo)) : ''} · ${[res.nuevas ? `${res.nuevas} nuevas` : '', res.cambian ? `${res.cambian} con importe cambiado` : '', res.colaboradores ? `${res.colaboradores} colaboradores nuevos` : ''].filter(Boolean).join(', ') || 'sin cambios'}` };
      }
      if (ruta === '/api/importar-descuentos' && c.aplicar) {
        return { accion: 'Importación de descuentos', detalle: (res) => `${c.periodo ? nombreMesTxt(periodo(c.periodo)) : ''} · ${[res.nuevos ? `${res.nuevos} ${res.nuevos === 1 ? 'descuento nuevo' : 'descuentos nuevos'}` : '', res.corrigen ? `${res.corrigen} ${res.corrigen === 1 ? 'corregido' : 'corregidos'}` : '', res.retencionesNuevas ? `${res.retencionesNuevas} ${res.retencionesNuevas === 1 ? 'retención nueva' : 'retenciones nuevas'}` : ''].filter(Boolean).join(', ') || 'sin cambios'}${(res.filas || []).filter((f) => f.estado === 'nuevo' || f.estado === 'corrige').map((f) => ` | ${f.nombre} · ${f.entidad} · ${f.tipo} · ${pesosTxt(f.importe)}${f.estado === 'corrige' ? ` (antes ${pesosTxt(f.corrige)})` : ''}`).join('')}` };
      }
      if (ruta === '/api/pagos') {
        return { accion: 'Pago registrado', detalle: (res, e) => { const p = e.pagos.find((x) => x.id === res.id); return `${nombreEnt(p.entidad_id)} · ${nombreMesTxt(p.mes)} · ${pesosTxt(p.importe)} · transferencia ${p.transferencia} · ${fechaTxt(p.fecha_pago)}${(() => { const k = comprobantesDe(p).length; return k ? ` · con ${k === 1 ? 'comprobante' : `${k} comprobantes`}` : ''; })()}`; } };
      }
      if ((m = ruta.match(/^\/api\/pagos\/(\d+)\/comprobante$/))) { const p = (estado.pagos || []).find((x) => x.id === Number(m[1])); return { accion: 'Comprobante adjuntado', detalle: (res) => (p ? `${nombreEnt(p.entidad_id)} · ${nombreMesTxt(p.mes)}${res && res.agregados > 1 ? ` · ${res.agregados} archivos` : ''}` : '') }; }
      if (ruta === '/api/cierres') return { accion: 'Mes cerrado', detalle: (res) => `${c.mes ? nombreMesTxt(periodo(c.mes)) : ''}${res && res.saldos ? ` · ${res.saldos} ${res.saldos === 1 ? 'saldo de Otros descuentos pasó' : 'saldos de Otros descuentos pasaron'} al mes siguiente` : ''}` };
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/importe$/))) { const r = ret(m[1]); return { accion: 'Importe definido', ret: Number(m[1]), detalle: () => `${descRet(r)} · ${pesosTxt(importe(c.importe_total))}` }; }
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/editar$/))) {
        const antes = { ...ret(m[1]) };
        const txt = (r) => ({
          Colaborador: nombreCol(r.colaborador_id), Entidad: nombreEnt(r.entidad_id), Período: r.periodo ? nombreMesTxt(r.periodo) : '',
          Total: r.importe_total != null ? pesosTxt(r.importe_total) : (r.regla || 'a definir'), Concepto: r.concepto || '', Expediente: r.expediente || '',
          Beneficiario: r.beneficiario || '', 'Doc. beneficiario': r.beneficiario_doc || '', 'Medio de cobro': r.beneficiario_cobro || '', Cuenta: r.beneficiario_cuenta || '',
        });
        return { accion: 'Retención editada', ret: Number(m[1]), detalle: (res, e) => {
          const a = txt(antes); const d = txt(e.retenciones.find((x) => x.id === res.id));
          const dif = Object.keys(a).filter((k) => a[k] !== d[k]).map((k) => `${k}: ${a[k] || '—'} → ${d[k] || '—'}`);
          return `${descRet(antes)} · ${dif.length ? dif.join(' · ') : 'sin cambios'}`;
        } };
      }
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/baja$/))) return { accion: 'Dejó de repetirse', ret: Number(m[1]), detalle: descRet(ret(m[1])) };
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/beneficiario$/))) return { accion: 'Beneficiario editado', ret: Number(m[1]), detalle: `${descRet(ret(m[1]))} · ${String(c.beneficiario || '').trim()}` };
    }
    if (metodo === 'DELETE') {
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)$/))) { const r = ret(m[1]); return { accion: 'Retención eliminada', ret: Number(m[1]), detalle: r ? `${descRet(r)} · ${r.importe_total != null ? pesosTxt(r.importe_total) : r.regla}` : '' }; }
      if ((m = ruta.match(/^\/api\/descuentos\/(\d+)$/))) { const d = estado.descuentos.find((x) => x.id === Number(m[1])); return { accion: 'Descuento eliminado', ret: d ? d.retencion_id : null, detalle: d ? `${descRet(ret(d.retencion_id))} · ${pesosTxt(d.importe)} · ${fechaTxt(d.fecha)}` : '' }; }
      if ((m = ruta.match(/^\/api\/empresas\/(\d+)$/))) return { accion: 'Empresa eliminada', detalle: (estado.empresas.find((x) => x.id === Number(m[1])) || {}).nombre || '' };
      if ((m = ruta.match(/^\/api\/pagos\/(\d+)\/comprobante\/(\d+)$/))) { const p = (estado.pagos || []).find((x) => x.id === Number(m[1])); const c = p && comprobantesDe(p)[Number(m[2])]; return { accion: 'Comprobante quitado', detalle: p ? `${nombreEnt(p.entidad_id)} · ${nombreMesTxt(p.mes)} · ${c ? c.nombre : ''}` : '' }; }
      if ((m = ruta.match(/^\/api\/pagos\/(\d+)$/))) { const p = (estado.pagos || []).find((x) => x.id === Number(m[1])); return { accion: 'Pago anulado', detalle: p ? `${nombreEnt(p.entidad_id)} · ${nombreMesTxt(p.mes)} · ${pesosTxt(p.importe)} · transferencia ${p.transferencia}` : '' }; }
      if ((m = ruta.match(/^\/api\/cierres\/(\d{4}-\d{2})$/))) return { accion: 'Mes reabierto', detalle: nombreMesTxt(m[1]) };
    }
    return null;
  }

  // ── Constancia por funcionario ──
  // Lo retenido a una persona entre dos meses (según la fecha de cada descuento), con sus retenciones y descuentos.

  function constancia(f) {
    const col = estado.colaboradores.find((x) => x.id === Number(f.colaborador_id));
    if (!col) throw new ErrorValidacion('Elegí el colaborador.');
    const desde = f.desde ? periodo(f.desde) : '0000-00';
    const hasta = f.hasta ? periodo(f.hasta) : '9999-12';
    if (desde > hasta) throw new ErrorValidacion('El mes "desde" no puede ser posterior al mes "hasta".');
    const emp = new Map(estado.empresas.map((x) => [x.id, x.nombre]));
    const enRango = (m) => m >= desde && m <= hasta;
    const retenciones = listarRetenciones({ colaborador_id: col.id })
      .map((r) => {
        const descuentos = estado.descuentos.filter((d) => d.retencion_id === r.id && enRango(d.fecha.slice(0, 7)))
          .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id)
          .map((d) => ({ fecha: d.fecha, tipo: d.tipo, empresa: emp.get(d.empresa_id) || '', importe: d.importe }));
        return { ...r, descuentos_rango: descuentos, total_rango: descuentos.reduce((a, d) => a + d.importe, 0) };
      })
      .filter((r) => r.descuentos_rango.length || enRango(r.periodo))
      .sort((a, b) => a.periodo.localeCompare(b.periodo) || a.entidad.localeCompare(b.entidad, 'es'));
    return {
      colaborador: { id: col.id, nombre: col.nombre, cedula: col.cedula },
      desde: f.desde ? desde : '', hasta: f.hasta ? hasta : '',
      retenciones, total: retenciones.reduce((a, r) => a + r.total_rango, 0),
      emitido: ahora(), usuario: usuarioActual || '',
    };
  }

  // ── Altas, bajas y la regla del tope ──

  function crearEntidad(datos) {
    const nombre = texto(datos.nombre, 'nombre de la entidad');
    const tipo = String(datos.tipo || '');
    if (!TIPOS_ENTIDAD.includes(tipo)) throw new ErrorValidacion('Indicá si la entidad es judicial, comercial u otros descuentos.');
    if (estado.entidades.some((x) => mismoNombre(x.nombre, nombre))) throw new ErrorValidacion('Ya existe una entidad con ese nombre.', 409);
    return modificar((e) => { const id = e.sig++; e.entidades.push({ id, nombre, tipo }); return { id }; });
  }

  function crearColaborador(datos) {
    const ci = cedula(datos.cedula);
    const nombre = texto(datos.nombre, 'nombre del colaborador');
    if (estado.colaboradores.some((x) => x.cedula === ci)) throw new ErrorValidacion('Ya existe un colaborador con esa cédula.', 409);
    return modificar((e) => { const id = e.sig++; e.colaboradores.push({ id, cedula: ci, nombre }); return { id }; });
  }

  function crearEmpresa(datos) {
    const nombre = texto(datos.nombre, 'nombre de la empresa');
    if (estado.empresas.some((x) => mismoNombre(x.nombre, nombre))) throw new ErrorValidacion('Ya existe una empresa con ese nombre.', 409);
    return modificar((e) => { const id = e.sig++; e.empresas.push({ id, nombre }); return { id }; });
  }

  function crearRetencion(datos) {
    const colaborador_id = entero(datos.colaborador_id, 'el colaborador');
    const entidad_id = entero(datos.entidad_id, 'la entidad');
    if (!estado.colaboradores.some((c) => c.id === colaborador_id)) throw new ErrorValidacion('El colaborador elegido no existe.');
    const entidad = estado.entidades.find((x) => x.id === entidad_id);
    if (!entidad) throw new ErrorValidacion('La entidad elegida no existe.');
    exigirAbierto(periodo(datos.periodo), 'cargar retenciones');
    exigirMesHabilitado(periodo(datos.periodo));
    const fila = {
      colaborador_id, entidad_id,
      periodo: periodo(datos.periodo),
      regla: reglaCanonica(datos.regla),
      importe_total: null,
      concepto: texto(datos.concepto, 'concepto', { obligatorio: false }),
      expediente: texto(datos.expediente, 'expediente / juzgado', { obligatorio: false }),
      beneficiario: entidad.tipo === 'judicial' ? texto(datos.beneficiario, 'beneficiario') : null,
      ...(entidad.tipo === 'judicial' ? datosBeneficiario(datos) : {}),
      cargado_por: texto(datos.cargado_por, 'quién la cargó', { max: 80 }),
      creado_en: ahora(),
      ...(sePuedeRepetir(entidad) ? datosMensual(datos) : {}),
    };
    // Si la orden es un porcentaje (p. ej. "25% Nominal"), el importe puede quedar a definir.
    if (datos.importe_total == null || datos.importe_total === '') {
      if (!fila.regla) throw new ErrorValidacion('Ingresá el importe total, o la regla (por ejemplo "25% Nominal") si todavía no se sabe el importe.');
    } else {
      fila.importe_total = importe(datos.importe_total, 'el importe total');
    }
    if (datosTope(datos, fila, entidad)) fila.tope = true;
    return modificar((e) => { const id = e.sig++; e.retenciones.push({ id, ...fila }); return { id }; });
  }

  // ── Retenciones que se repiten todos los meses ──
  // La retención original ("plantilla") lleva mensual=true; cada mes siguiente se crea una copia con origen_id.

  function datosMensual(datos) {
    if (!datos.mensual) return {};
    const hasta = datos.hasta ? periodo(datos.hasta) : null;
    if (hasta && hasta < periodo(datos.periodo)) throw new ErrorValidacion('El mes de fin no puede ser anterior al período.');
    return { mensual: true, hasta };
  }

  const mesDeHoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  function mesSiguiente(m) { const [a, x] = m.split('-').map(Number); return x === 12 ? `${a + 1}-01` : `${a}-${String(x + 1).padStart(2, '0')}`; }
  const esPorcentaje = (regla) => /%/.test(regla || '');

  // Deuda con porcentaje máximo (tope): una orden comercial con un saldo total, de la que cada mes se retiene como máximo
  // el porcentaje. Pasa sola de un mes al otro con lo que le falta, y al llegar a 0 queda completa (se cancela).
  // Lo que un mes no se llegó a descontar queda en el saldo: no se suma al mes siguiente por encima del porcentaje.
  function datosTope(datos, fila, entidad) {
    if (!datos.tope) return false;
    if (entidad.tipo === 'judicial') throw new ErrorValidacion('El saldo con porcentaje máximo es solo para las entidades comerciales y otros descuentos.');
    if (leerRegla(fila.regla).porcentaje == null) throw new ErrorValidacion('El saldo con porcentaje máximo se usa con las retenciones por porcentaje.');
    if (fila.importe_total == null) throw new ErrorValidacion('Ingresá el saldo total a descontar, por ejemplo 50.000.');
    return true;
  }

  // Copias mensuales que faltan crear hasta el mes actual.
  function mensualesFaltantes(e) {
    const limite = mesDeTrabajoDe(e);
    const hay = new Set(e.retenciones.filter((r) => r.origen_id).map((r) => `${r.origen_id}|${r.periodo}`));
    const faltan = [];
    const ent = new Map(e.entidades.map((x) => [x.id, x]));
    for (const t of e.retenciones.filter((r) => r.mensual && sePuedeRepetir(ent.get(r.entidad_id)))) {
      for (let m = mesSiguiente(t.periodo); m <= limite; m = mesSiguiente(m)) {
        if ((t.hasta && m > t.hasta) || (t.baja && m >= t.baja)) break;
        if (hay.has(`${t.id}|${m}`) || (t.omitidos || []).includes(m) || (e.cierres || []).some((x) => x.mes === m)) continue;
        faltan.push({
          colaborador_id: t.colaborador_id, entidad_id: t.entidad_id, periodo: m, regla: t.regla || '',
          importe_total: esPorcentaje(t.regla) ? null : t.importe_total,
          concepto: t.concepto || '', expediente: t.expediente || '', beneficiario: t.beneficiario,
          ...(t.beneficiario_doc ? { beneficiario_doc: t.beneficiario_doc } : {}),
          ...(t.beneficiario_cobro ? { beneficiario_cobro: t.beneficiario_cobro } : {}),
          ...(t.beneficiario_cuenta ? { beneficiario_cuenta: t.beneficiario_cuenta } : {}),
          cargado_por: 'Automática (se repite cada mes)', creado_en: ahora(), origen_id: t.id,
        });
      }
    }
    return faltan;
  }

  // La entidad "Otros descuentos" se cargó como comercial: pasa a su propio tipo.
  const otrosComoComercial = (e) => e.entidades.filter((x) => x.tipo === 'comercial' && normalizar(x.nombre) === 'otros descuentos');

  // Copias que dejó una sincronización fallida el 10 y 11/11/2026: un guardado llegó a GitHub pero la respuesta se perdió,
  // y al juntar los datos lo ya subido se tomó como nuevo y se volvió a agregar con otros números.
  // Se quitan solo si siguen siendo idénticas a la original (mismo momento de carga e importes).
  const COPIAS_SYNC = {
    colaboradores: { 1240: 1208, 1241: 1213, 1242: 1216, 1243: 1219, 1244: 1226, 1245: 1228 },
    retenciones: { 1246: 1209, 1247: 1214, 1248: 1217, 1249: 1220, 1250: 1225, 1251: 1227, 1252: 1229 },
    descuentos: [1253, 1276],
  };
  function copiasSync(e) {
    const col = new Map(); const ret = new Map(); const desc = new Map();
    for (const [c, o] of Object.entries(COPIAS_SYNC.colaboradores)) {
      const x = e.colaboradores.find((y) => y.id === Number(c)); const y = e.colaboradores.find((z) => z.id === o);
      if (x && y && x.cedula === y.cedula) col.set(x.id, y.id);
    }
    for (const [c, o] of Object.entries(COPIAS_SYNC.retenciones)) {
      const x = e.retenciones.find((y) => y.id === Number(c)); const y = e.retenciones.find((z) => z.id === o);
      if (x && y && x.creado_en === y.creado_en && x.importe_total === y.importe_total && x.entidad_id === y.entidad_id && x.periodo === y.periodo
        && (col.get(x.colaborador_id) || x.colaborador_id) === y.colaborador_id) ret.set(x.id, y.id);
    }
    const [desde, hasta] = COPIAS_SYNC.descuentos;
    for (const x of e.descuentos.filter((d) => d.id >= desde && d.id <= hasta)) {
      const rid = ret.get(x.retencion_id) || x.retencion_id;
      const y = e.descuentos.find((d) => d.id < desde && d.retencion_id === rid && d.creado_en === x.creado_en && d.importe === x.importe && d.fecha === x.fecha && d.tipo === x.tipo && d.empresa_id === x.empresa_id);
      if (y) desc.set(x.id, y.id);
    }
    // Una retención copiada solo se quita si todos sus descuentos también son copias.
    for (const id of [...ret.keys()]) if (e.descuentos.some((d) => d.retencion_id === id && !desc.has(d.id))) ret.delete(id);
    // Y un descuento copiado sobre una retención copiada que se conserva, se conserva también.
    for (const id of [...desc.keys()]) { const rid = e.descuentos.find((d) => d.id === id).retencion_id; if (COPIAS_SYNC.retenciones[rid] && !ret.has(rid)) desc.delete(id); }
    return { col, ret, desc, total: col.size + ret.size + desc.size };
  }
  function quitarCopiasSync(e) {
    const { col, ret, desc } = copiasSync(e);
    e.descuentos = e.descuentos.filter((d) => !desc.has(d.id));
    e.retenciones = e.retenciones.filter((r) => !ret.has(r.id));
    for (const r of e.retenciones) {
      if (col.has(r.colaborador_id)) r.colaborador_id = col.get(r.colaborador_id);
      if (ret.has(r.origen_id)) r.origen_id = ret.get(r.origen_id);
    }
    e.colaboradores = e.colaboradores.filter((c) => !col.has(c.id) || e.retenciones.some((r) => r.colaborador_id === c.id));
    // El pago queda con el importe que realmente se transfirió; solo se quitan las líneas de las copias.
    for (const p of e.pagos || []) if (p.items) p.items = p.items.filter((i) => !ret.has(i.retencion_id));
    return { colaboradores: col.size, retenciones: ret.size, descuentos: desc.size };
  }

  async function crearMensuales() {
    if (copiasSync(estado).total) {
      registroPendiente = { accion: 'Duplicados quitados', detalle: (r) => `Copias de la sincronización del 10 y 11/11: ${r.colaboradores} colaboradores, ${r.retenciones} retenciones y ${r.descuentos} descuentos` };
      await modificar(quitarCopiasSync);
    }
    if (otrosComoComercial(estado).length) await modificar((e) => { otrosComoComercial(e).forEach((x) => { x.tipo = 'otros'; delete x.pasa_saldo; }); });
    // Copias automáticas de meses todavía no habilitados (se crearon antes de esta regla): se quitan si no tienen
    // descuentos ni cambios; se vuelven a crear solas cuando se cierre el mes de trabajo.
    const deMas = (e) => { const lim = mesDeTrabajoDe(e); return e.retenciones.filter((r) => r.origen_id && r.periodo > lim && !r.editado_en && !e.descuentos.some((d) => d.retencion_id === r.id)); };
    if (deMas(estado).length) await modificar((e) => { const ids = new Set(deMas(e).map((r) => r.id)); e.retenciones = e.retenciones.filter((r) => !ids.has(r.id)); });
    if (!mensualesFaltantes(estado).length) return;
    await modificar((e) => { for (const r of mensualesFaltantes(e)) e.retenciones.push({ id: e.sig++, ...r }); });
  }

  // Deja de repetir una retención mensual desde el mes que viene (lo ya creado queda).
  function darDeBaja(id) {
    const r = estado.retenciones.find((x) => x.id === Number(id));
    if (!r) throw new ErrorValidacion('La retención no existe.', 404);
    const tId = r.mensual ? r.id : r.origen_id;
    if (!tId || !repiteActiva(r)) throw new ErrorValidacion('Esta retención no se repite todos los meses.');
    const desde = mesSiguiente(mesDeTrabajo());
    return modificar((e) => { e.retenciones.find((x) => x.id === tId).baja = desde; return { ok: true, desde }; });
  }

  // Cambia los datos del beneficiario de una retención judicial (y de sus copias mensuales).
  function editarBeneficiario(id, datos) {
    const n = Number(id);
    const r = estado.retenciones.find((x) => x.id === n);
    if (!r) throw new ErrorValidacion('La retención no existe.', 404);
    if (estado.entidades.find((x) => x.id === r.entidad_id).tipo !== 'judicial') throw new ErrorValidacion('Solo las retenciones judiciales tienen beneficiario.');
    const cambios = { beneficiario: texto(datos.beneficiario, 'nombre y apellido del beneficiario'), ...datosBeneficiario(datos) };
    const familia = r.mensual ? r.id : r.origen_id;
    return modificar((e) => {
      let cuantas = 0;
      for (const x of e.retenciones) {
        if (x.id === n || (familia && (x.id === familia || x.origen_id === familia))) { Object.assign(x, cambios); cuantas += 1; }
      }
      return { ok: true, retenciones: cuantas };
    });
  }

  // Define (o corrige) el importe total de una retención; nunca por debajo de lo ya descontado.
  // Corregir una retención mal cargada. Se pueden cambiar todos sus datos menos quién la cargó y si se repite.
  function editarRetencion(id, datos) {
    const n = Number(id);
    const r = estado.retenciones.find((x) => x.id === n);
    if (!r) throw new ErrorValidacion('La retención no existe.', 404);
    exigirAbierto(r.periodo, 'editar la retención');
    const colaborador_id = entero(datos.colaborador_id, 'el colaborador');
    const entidad_id = entero(datos.entidad_id, 'la entidad');
    if (!estado.colaboradores.some((c) => c.id === colaborador_id)) throw new ErrorValidacion('El colaborador elegido no existe.');
    const entidad = estado.entidades.find((x) => x.id === entidad_id);
    if (!entidad) throw new ErrorValidacion('La entidad elegida no existe.');
    const nuevoPeriodo = periodo(datos.periodo);
    if (nuevoPeriodo !== r.periodo) { exigirAbierto(nuevoPeriodo, 'pasar la retención a ese mes'); exigirMesHabilitado(nuevoPeriodo); }
    const seRepite = Boolean(r.mensual || r.origen_id);
    if (seRepite && nuevoPeriodo !== r.periodo) throw new ErrorValidacion('Esta retención se repite cada mes: no se le puede cambiar el período.');
    if (seRepite && !sePuedeRepetir(entidad)) throw new ErrorValidacion('Esta retención se repite cada mes: la entidad tiene que ser judicial.');
    const cambios = {
      colaborador_id, entidad_id, periodo: nuevoPeriodo,
      regla: reglaCanonica(datos.regla),
      importe_total: null,
      concepto: texto(datos.concepto, 'concepto', { obligatorio: false }),
      expediente: texto(datos.expediente, 'expediente / juzgado', { obligatorio: false }),
      beneficiario: entidad.tipo === 'judicial' ? texto(datos.beneficiario, 'beneficiario') : null,
      ...(entidad.tipo === 'judicial' ? datosBeneficiario(datos) : { beneficiario_doc: '', beneficiario_cobro: '', beneficiario_cuenta: '' }),
    };
    if (datos.importe_total == null || datos.importe_total === '') {
      if (!cambios.regla) throw new ErrorValidacion('Ingresá el importe total, o la regla (por ejemplo "25% Nominal") si todavía no se sabe el importe.');
    } else {
      cambios.importe_total = importe(datos.importe_total, 'el importe total');
      const ya = descontadoDe(estado, n);
      if (cambios.importe_total < ya) throw new ErrorValidacion(`Ya se descontaron ${pesosTxt(ya)}: el importe total no puede ser menor.`, 409);
    }
    const conTope = datosTope(datos, cambios, entidad);
    return modificar((e) => {
      const x = e.retenciones.find((y) => y.id === n);
      Object.assign(x, cambios, { editado_por: usuarioActual || '', editado_en: ahora() });
      if (!sePuedeRepetir(entidad)) { delete x.mensual; delete x.hasta; }
      if (conTope) x.tope = true; else delete x.tope;
      // El beneficiario es el mismo para todos los meses de una retención que se repite.
      const familia = x.mensual ? x.id : x.origen_id;
      if (familia && entidad.tipo === 'judicial') {
        const benef = { beneficiario: cambios.beneficiario, beneficiario_doc: cambios.beneficiario_doc, beneficiario_cobro: cambios.beneficiario_cobro, beneficiario_cuenta: cambios.beneficiario_cuenta };
        e.retenciones.filter((y) => y.id !== n && (y.id === familia || y.origen_id === familia) && !cierreDe(y.periodo)).forEach((y) => Object.assign(y, benef));
      }
      return { ok: true, id: n };
    });
  }

  function definirImporte(id, datos) {
    const n = Number(id);
    const ret = estado.retenciones.find((r) => r.id === n);
    if (!ret) throw new ErrorValidacion('La retención no existe.', 404);
    exigirAbierto(ret.periodo, 'cambiar el importe');
    const total = importe(datos.importe_total, 'el importe total');
    if (total < descontadoDe(estado, n)) throw new ErrorValidacion('El importe total no puede ser menor a lo que ya se descontó.', 409);
    return modificar((e) => { e.retenciones.find((r) => r.id === n).importe_total = total; return { ok: true }; });
  }

  // Agrega retenciones desde un archivo de importación (no borra nada de lo que ya hay).
  // Crea los colaboradores y entidades que falten; no repite una retención ya cargada.
  function importarRetenciones(datos) {
    if (!datos || datos.tipo !== 'importacion-retenciones' || !Array.isArray(datos.retenciones || datos.colaboradores)
      || (datos.retenciones && !Array.isArray(datos.retenciones)) || (datos.empresas && !Array.isArray(datos.empresas)) || (datos.colaboradores && !Array.isArray(datos.colaboradores))) {
      throw new ErrorValidacion('El archivo no es una importación de retenciones.');
    }
    return modificar((e) => {
      const res = { retenciones: 0, colaboradores: 0, entidades: 0, repetidas: 0, ejemplosQuitados: Boolean(e.ejemplos) };
      // Los datos de ejemplo no se mezclan con los reales.
      if (e.ejemplos) { e.colaboradores = []; e.entidades = []; e.empresas = []; e.retenciones = []; e.descuentos = []; }
      // Empresas que falten (no repite nombres ya cargados).
      res.empresas = 0;
      for (const nom of datos.empresas || []) {
        const nombre = texto(nom, 'nombre de la empresa', { obligatorio: false });
        if (!nombre || e.empresas.some((x) => mismoNombre(x.nombre, nombre))) continue;
        e.empresas.push({ id: e.sig++, nombre });
        res.empresas += 1;
      }
      const colPorCi = new Map(e.colaboradores.map((c) => [c.cedula, c]));
      // Colaboradores sueltos (listado de funcionarios): se agregan los que falten; los ya cargados no se tocan.
      for (const x of datos.colaboradores || []) {
        const ci = String(x.cedula || '').replace(/\D/g, '');
        if (!/^\d{6,8}$/.test(ci)) throw new ErrorValidacion(`Cédula inválida en la importación: ${x.cedula}`);
        if (colPorCi.has(ci)) { res.colaboradoresYa = (res.colaboradoresYa || 0) + 1; continue; }
        const col = { id: e.sig++, cedula: ci, nombre: texto(x.nombre, 'nombre') };
        e.colaboradores.push(col); colPorCi.set(ci, col); res.colaboradores += 1;
      }
      const entPorNombre = new Map(e.entidades.map((x) => [normalizar(x.nombre), x]));
      const claveRet = (r) => [r.colaborador_id, r.entidad_id, r.periodo, r.importe_total ?? '', reglaCanonica(r.regla, { exigirBase: false }), r.concepto || ''].join('|');
      const existentes = new Map(e.retenciones.map((r) => [claveRet(r), r]));
      for (const x of datos.retenciones || []) {
        const ci = String(x.cedula || '').replace(/\D/g, '');
        if (!/^\d{6,8}$/.test(ci)) throw new ErrorValidacion(`Cédula inválida en la importación: ${x.cedula}`);
        let col = colPorCi.get(ci);
        if (!col) { col = { id: e.sig++, cedula: ci, nombre: texto(x.nombre, 'nombre') }; e.colaboradores.push(col); colPorCi.set(ci, col); res.colaboradores += 1; }
        const tipo = TIPOS_ENTIDAD.includes(x.tipo_entidad) ? x.tipo_entidad : 'comercial';
        let ent = entPorNombre.get(normalizar(x.entidad));
        if (!ent) { ent = { id: e.sig++, nombre: texto(x.entidad, 'entidad'), tipo }; e.entidades.push(ent); entPorNombre.set(normalizar(ent.nombre), ent); res.entidades += 1; }
        const r = {
          colaborador_id: col.id, entidad_id: ent.id, periodo: exigirAbierto(periodo(x.periodo), 'importar retenciones'),
          regla: reglaCanonica(x.regla),
          importe_total: x.importe_total == null ? null : importe(x.importe_total, 'el importe total'),
          concepto: texto(x.concepto, 'concepto', { obligatorio: false }),
          expediente: texto(x.expediente, 'expediente', { obligatorio: false }),
          beneficiario: ent.tipo === 'judicial' ? (texto(x.beneficiario, 'beneficiario', { obligatorio: false }) || 'A completar') : null,
          ...(ent.tipo === 'judicial' ? datosBeneficiario(x) : {}),
          cargado_por: texto(x.cargado_por || 'Importación', 'quién la cargó', { max: 80 }),
          creado_en: ahora(),
          ...(sePuedeRepetir(ent) ? datosMensual(x) : {}),
        };
        if (r.importe_total == null && !r.regla) throw new ErrorValidacion(`Falta el importe o la regla de ${col.nombre}.`);
        const ya = existentes.get(claveRet(r));
        if (ya) {
          res.repetidas += 1;
          // Si ya estaba cargada sin repetirse, el archivo puede marcarla como mensual.
          if (r.mensual && !ya.mensual && !ya.origen_id) { ya.mensual = true; ya.hasta = r.hasta; res.mensualesNuevas = (res.mensualesNuevas || 0) + 1; }
          // Completa el beneficiario si todavía decía "A completar".
          if (ya.beneficiario === 'A completar' && r.beneficiario && r.beneficiario !== 'A completar') {
            const datosB = { beneficiario: r.beneficiario, beneficiario_doc: r.beneficiario_doc, beneficiario_cobro: r.beneficiario_cobro, beneficiario_cuenta: r.beneficiario_cuenta };
            const familia = ya.mensual ? ya.id : ya.origen_id;
            for (const z of e.retenciones) if (z === ya || (familia && (z.id === familia || z.origen_id === familia) && z.beneficiario === 'A completar')) Object.assign(z, datosB);
            res.beneficiarios = (res.beneficiarios || 0) + 1;
          }
          continue;
        }
        const nueva = { id: e.sig++, ...r };
        existentes.set(claveRet(r), nueva);
        e.retenciones.push(nueva);
        res.retenciones += 1;
      }
      e.ejemplos = false;
      return res;
    });
  }

  // ── Importar la planilla mensual de cooperativas y ANDA (Excel) ──
  // La pantalla lee el Excel y manda una fila por valor: { fila, cedula, nombre, entidad, valor }.
  // Con aplicar=false solo devuelve qué va a pasar con cada fila; con aplicar=true lo guarda.
  // Nunca borra nada: lo que está en el sistema y no en la planilla solo se avisa.
  function leerValorPlanilla(v) {
    if (typeof v === 'number') {
      if (!(v > 0)) throw new ErrorValidacion('el importe tiene que ser mayor a cero');
      return { importe_total: Math.round(v * 100), regla: '' };
    }
    const t = String(v ?? '').trim().replace(/\s+/g, ' ');
    if (!t) throw new ErrorValidacion('está vacía');
    if (/%/.test(t)) {
      const { porcentaje, base } = leerRegla(t);
      if (porcentaje == null) throw new ErrorValidacion(`no entiendo "${t}"`);
      if (!base) throw new ErrorValidacion(`"${t}": falta decir si es del nominal o del líquido`);
      return { importe_total: null, regla: reglaCanonica(t) };
    }
    const bpc = t.match(/^(\d+(?:[.,]\d+)?)\s*bpc$/i);
    if (bpc) return { importe_total: null, regla: `${bpc[1].replace('.', ',')} BPC` };
    let s = t.replace(/\$|UYU|l[ií]quidos?|nominal(es)?|\s/gi, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    if (!/^\d+(\.\d+)?$/.test(s) || !(Number(s) > 0)) throw new ErrorValidacion(`no entiendo "${t}"`);
    return { importe_total: Math.round(Number(s) * 100), regla: '' };
  }
  const valorTxt = (x) => (x.importe_total != null ? pesosTxt(x.importe_total) : x.regla || '');

  async function importarPlanilla(datos) {
    const mes = periodo(datos && datos.periodo);
    if (!Array.isArray(datos.filas) || !datos.filas.length) throw new ErrorValidacion('La planilla no tiene valores de cooperativas o ANDA para importar.');
    if (datos.filas.length > 3000) throw new ErrorValidacion('La planilla tiene demasiadas filas.');
    const cerrado = cierreDe(mes);
    const esAdmin = (await permisos()).admin;
    const plan = (e) => {
      const colPorCi = new Map(e.colaboradores.map((c) => [c.cedula, c]));
      const entPorNombre = new Map(e.entidades.map((x) => [normalizar(x.nombre).trim(), x]));
      const buscarEnt = (nombre) => {
        const n = normalizar(nombre).trim();
        if (entPorNombre.has(n)) return entPorNombre.get(n);
        // "COPAC" también encuentra "Cooperativa COPAC".
        const parecidas = e.entidades.filter((x) => x.tipo !== 'judicial' && new RegExp(`(^|\\W)${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`).test(normalizar(x.nombre)));
        return parecidas.length === 1 ? parecidas[0] : null;
      };
      const usadas = new Set();
      const filas = [];
      const entidadesVistas = new Set();
      for (const x of datos.filas) {
        const f = { fila: x.fila, nombre: String(x.nombre || '').trim().replace(/\s+/g, ' '), cedula: String(x.cedula ?? '').replace(/\D/g, ''), entidad: String(x.entidad || '').trim(), valor: '' };
        filas.push(f);
        try {
          const v = leerValorPlanilla(x.valor);
          Object.assign(f, v, { valor: valorTxt(v) });
          if (!/^\d{6,8}$/.test(f.cedula)) throw new ErrorValidacion(f.cedula ? `la cédula ${f.cedula} no es válida` : 'falta la cédula');
          let col = colPorCi.get(f.cedula);
          if (!col) {
            try { cedula(f.cedula); } catch { throw new ErrorValidacion(`la cédula ${f.cedula} no es válida (revisá el dígito verificador)`); }
            if (!f.nombre) throw new ErrorValidacion('falta el nombre');
            col = { id: e.sig++, cedula: f.cedula, nombre: f.nombre };
            e.colaboradores.push(col); colPorCi.set(f.cedula, col); f.colaboradorNuevo = true;
          }
          f.nombre = col.nombre;
          let ent = buscarEnt(f.entidad);
          if (ent && ent.tipo === 'judicial') throw new ErrorValidacion(`${ent.nombre} es judicial: las judiciales no se importan desde acá`);
          if (!ent) {
            if (!esAdmin) throw new ErrorValidacion(`la entidad ${f.entidad} no existe y solo el administrador puede agregarla`);
            ent = { id: e.sig++, nombre: texto(f.entidad, 'entidad', { max: 80 }), tipo: 'comercial' };
            e.entidades.push(ent); entPorNombre.set(normalizar(ent.nombre).trim(), ent); f.entidadNueva = true;
          }
          f.entidad = ent.nombre;
          entidadesVistas.add(ent.id);
          if (cerrado) throw new ErrorValidacion(`${nombreMesTxt(mes)} está cerrado`);
          const delMes = e.retenciones.filter((r) => r.colaborador_id === col.id && r.entidad_id === ent.id && r.periodo === mes && !usadas.has(r.id));
          // Una deuda con porcentaje máximo pasa sola de mes a mes: si la planilla trae el mismo porcentaje, ya está.
          const igual = delMes.find((r) => (r.tope ? '' : (r.importe_total ?? null)) === (r.tope ? '' : f.importe_total) && (r.regla || '') === f.regla);
          if (igual) { usadas.add(igual.id); f.estado = 'igual'; continue; }
          const otra = delMes[0];
          if (otra) {
            usadas.add(otra.id);
            if (otra.tope) throw new ErrorValidacion(`en el sistema es una deuda con máximo de ${otra.regla} por mes: cambiala a mano si hace falta`);
            const desc = descontadoDe(e, otra.id);
            f.antes = valorTxt(otra);
            if (f.importe_total != null && f.importe_total < desc) throw new ErrorValidacion(`en el sistema dice ${f.antes} y ya se descontaron ${pesosTxt(desc)}: no se puede bajar a ${f.valor}`);
            if (f.importe_total == null && desc) throw new ErrorValidacion(`en el sistema dice ${f.antes} y ya tiene descuentos: cambiala a mano`);
            Object.assign(otra, { importe_total: f.importe_total, regla: f.regla, editado_por: usuarioActual || '', editado_en: ahora() });
            delete otra.tope;
            f.estado = 'cambia';
            continue;
          }
          const id = e.sig++;
          usadas.add(id);
          e.retenciones.push({
            id, colaborador_id: col.id, entidad_id: ent.id, periodo: mes, regla: f.regla, importe_total: f.importe_total,
            concepto: '', expediente: '', beneficiario: null, cargado_por: texto(datos.cargado_por || usuarioActual || 'Importación de planilla', 'quién la cargó', { max: 80 }), creado_en: ahora(),
          });
          f.estado = 'nueva';
        } catch (err) {
          if (!(err instanceof ErrorValidacion)) throw err;
          f.estado = 'error'; f.error = err.message;
        }
      }
      // Lo que ya está cargado en el mes para esas entidades y la planilla no trae (no se toca).
      const col = new Map(e.colaboradores.map((c) => [c.id, c]));
      const ent = new Map(e.entidades.map((x) => [x.id, x]));
      const sobran = e.retenciones.filter((r) => r.periodo === mes && entidadesVistas.has(r.entidad_id) && !usadas.has(r.id))
        .map((r) => ({ nombre: (col.get(r.colaborador_id) || {}).nombre || '', cedula: (col.get(r.colaborador_id) || {}).cedula || '', entidad: (ent.get(r.entidad_id) || {}).nombre || '', valor: valorTxt(r), id: r.id }));
      const cuenta = (k) => filas.filter((f) => f.estado === k).length;
      return {
        periodo: mes, filas, sobran,
        nuevas: cuenta('nueva'), iguales: cuenta('igual'), cambian: cuenta('cambia'), errores: cuenta('error'),
        colaboradores: filas.filter((f) => f.colaboradorNuevo).length, entidades: filas.filter((f) => f.entidadNueva).map((f) => f.entidad),
      };
    };
    if (!datos.aplicar) return plan(structuredClone(estado));
    const previa = plan(structuredClone(estado));
    if (!previa.nuevas && !previa.cambian) throw new ErrorValidacion('No hay nada nuevo para cargar: todo lo de la planilla ya está en el sistema.');
    return modificar((e) => plan(e));
  }

  // ── Importar descuentos desde un Excel (control de recibos) ──
  // Cada fila: cédula, entidad (o "Judicial"), cuál retención si tiene varias, tipo (1Q, 2Q, Egresos…), importe y empresa.
  // Si la fila trae "Dice hoy el sistema", es una corrección: se cambia el importe de ese descuento (no se duplica).
  // Si el mismo descuento ya estaba cargado, se saltea. Si la persona no tiene retención y la fila trae una regla con %,
  // se crea la retención (solo perfiles Admin y Retenciones).
  function leerTipoDescuento(t) {
    const s = normalizar(t).replace(/[ª°º.]/g, '').trim();
    if (/^(1q|1|1 ?quincena|primera( quincena)?)$/.test(s)) return '1Q';
    if (/^(2q|2|2 ?quincena|segunda( quincena)?|mensual|2 ?quincena \/ mensual)$/.test(s)) return '2Q';
    if (/^egresos?$/.test(s)) return 'Egresos';
    if (/^ajustes?( \/ otra)?$/.test(s)) return 'Ajustes';
    if (/^licencias?$/.test(s)) return 'Licencias';
    if (/^aguinaldos?$/.test(s)) return 'Aguinaldo';
    throw new ErrorValidacion(t ? `el tipo "${t}" no es válido (1Q, 2Q, Egresos, Ajustes, Licencias o Aguinaldo)` : 'falta el tipo (1Q, 2Q, Egresos…)');
  }
  function leerPesos(v, campo) {
    if (v == null || v === '') return null;
    let n = v;
    if (typeof v !== 'number') {
      let t = String(v).replace(/[$\s]/g, '');
      if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.'); else t = t.replace(/,/g, '');
      n = Number(t);
    }
    if (!Number.isFinite(n) || n <= 0) throw new ErrorValidacion(`${campo} no es un número válido`);
    return Math.round(n * 100);
  }

  async function importarDescuentos(datos) {
    const mes = periodo(datos && datos.periodo);
    if (!Array.isArray(datos.filas) || !datos.filas.length) throw new ErrorValidacion('El archivo no tiene descuentos para importar.');
    if (datos.filas.length > 3000) throw new ErrorValidacion('El archivo tiene demasiadas filas.');
    const puedeCrear = await tieneAlgunPerfil(['admin', 'retenciones']);
    const quien = texto(datos.descontado_por || usuarioActual || 'Importación de descuentos', 'quién hizo el descuento', { max: 80 });
    const fechaDesc = fecha(datos.fecha || (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })());
    const plan = (e) => {
      const colPorCi = new Map(e.colaboradores.map((c) => [c.cedula, c]));
      const entPorId = new Map(e.entidades.map((x) => [x.id, x]));
      const empresaDe = (nombre) => e.empresas.find((x) => normalizar(x.nombre).trim() === normalizar(nombre).trim()) || null;
      const entidadesDe = (nombre) => {
        const n = normalizar(nombre).trim();
        if (!n) return [];
        if (/^(judicial(es)?|juzgado|retencion judicial|pension alimenticia)$/.test(n)) return e.entidades.filter((x) => x.tipo === 'judicial');
        if (/^(otros descuentos|otros|adelantos?)$/.test(n)) return e.entidades.filter((x) => x.tipo === 'otros');
        const exacta = e.entidades.filter((x) => normalizar(x.nombre).trim() === n);
        if (exacta.length) return exacta;
        return e.entidades.filter((x) => new RegExp(`(^|\\W)${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`).test(normalizar(x.nombre)));
      };
      const usados = new Set(); // descuentos ya existentes que una fila del archivo reconoció
      const filas = [];
      for (const x of datos.filas) {
        const f = { fila: x.fila, nombre: String(x.nombre || '').trim(), cedula: String(x.cedula ?? '').replace(/\D/g, ''), entidad: String(x.entidad || '').trim(), retencion: String(x.retencion ?? '').trim(), tipo: String(x.tipo ?? '').trim(), empresa: String(x.empresa || '').trim() };
        filas.push(f);
        try {
          f.tipo = leerTipoDescuento(x.tipo);
          f.importe = leerPesos(x.importe, 'el importe');
          if (f.importe == null) throw new ErrorValidacion('falta el importe');
          f.corrige = leerPesos(x.corrige, '"Dice hoy el sistema"');
          if (!/^\d{6,8}$/.test(f.cedula)) throw new ErrorValidacion(f.cedula ? `la cédula ${f.cedula} no es válida` : 'falta la cédula');
          const col = colPorCi.get(f.cedula);
          if (!col) throw new ErrorValidacion('la persona no está cargada en el sistema');
          f.nombre = col.nombre;
          const ents = entidadesDe(f.entidad);
          if (!ents.length) throw new ErrorValidacion(f.entidad ? `no encontré la entidad ${f.entidad}` : 'falta la entidad');
          const idsEnt = new Set(ents.map((y) => y.id));
          let cands = e.retenciones.filter((r) => r.colaborador_id === col.id && idsEnt.has(r.entidad_id)
            && (r.periodo === mes || (r.periodo < mes && r.tope && r.importe_total != null && r.importe_total - descontadoDe(e, r.id) > 0)));
          // Si tiene varias, la columna "Retención" dice cuál: beneficiario, regla (20% Nominal) o importe de la orden.
          if (cands.length > 1 && f.retencion) {
            const t = normalizar(f.retencion).trim();
            const num = leerPesosSuave(f.retencion);
            const elegidas = cands.filter((r) => (r.beneficiario && (normalizar(r.beneficiario).includes(t) || t.includes(normalizar(r.beneficiario))))
              || (r.regla && normalizar(reglaCanonica(r.regla, { exigirBase: false })) === normalizar(reglaCanonica(f.retencion, { exigirBase: false })))
              || (num != null && r.importe_total === num));
            if (elegidas.length) cands = elegidas;
          }
          let ret = cands[0];
          if (cands.length > 1) {
            throw new ErrorValidacion(`tiene ${cands.length} retenciones de ${entPorId.get(cands[0].entidad_id).nombre} en ${nombreMesTxt(mes)}: escribí en la columna "Retención" cuál es (beneficiario, regla o importe de la orden)`);
          }
          f.entidad = ret ? entPorId.get(ret.entidad_id).nombre : f.entidad;
          if (cierreDe(mes)) throw new ErrorValidacion(`${nombreMesTxt(mes)} está cerrado`);
          const emp = empresaDe(f.empresa);
          if (!f.empresa) throw new ErrorValidacion('falta la empresa donde se retuvo');
          if (!emp) throw new ErrorValidacion(`la empresa ${f.empresa} no existe en el sistema`);
          f.empresa = emp.nombre;
          if (!ret) {
            // Sin retención: se crea si la fila trae la regla con porcentaje.
            if (f.corrige != null) throw new ErrorValidacion('no tiene una retención de ese tipo en el mes: no hay nada para corregir');
            const regla = String(x.retencion || '').trim();
            if (!esPorcentaje(regla)) throw new ErrorValidacion(`no tiene retención de ${ents.length === 1 ? ents[0].nombre : f.entidad} en ${nombreMesTxt(mes)}: creala primero, o escribí en "Retención" el porcentaje (por ejemplo 23% Líquido)`);
            if (!puedeCrear) throw new ErrorValidacion('no tiene retención en el mes, y solo los perfiles Admin y Retenciones pueden crearla');
            const ent = ents.length === 1 ? ents[0] : (ents.find((y) => /sin especificar/i.test(y.nombre)) || ents[0]);
            exigirMesHabilitado(mes);
            ret = {
              id: e.sig++, colaborador_id: col.id, entidad_id: ent.id, periodo: mes, regla: reglaCanonica(regla), importe_total: null,
              concepto: '', expediente: '', beneficiario: ent.tipo === 'judicial' ? 'A completar' : null,
              cargado_por: quien, creado_en: ahora(), ...(sePuedeRepetir(ent) ? { mensual: true, hasta: null } : {}),
            };
            e.retenciones.push(ret);
            f.retencionNueva = `${ent.nombre} · ${ret.regla}${ret.mensual ? ' · se repite cada mes' : ''}${ret.beneficiario ? ' · beneficiario a completar' : ''}`;
            f.entidad = ent.nombre;
          }
          f.retencion = [ret.regla ? reglaCanonica(ret.regla, { exigirBase: false }) : '', ret.importe_total != null ? pesosTxt(ret.importe_total) : '', ret.beneficiario && ret.beneficiario !== 'A completar' ? ret.beneficiario : ''].filter(Boolean).join(' · ');
          const deRet = e.descuentos.filter((d) => d.retencion_id === ret.id && d.tipo === f.tipo && !usados.has(d.id));
          const limite = (extra) => {
            if (ret.importe_total == null) return;
            const pendiente = ret.importe_total - descontadoDe(e, ret.id) + extra;
            if (f.importe > pendiente) throw new ErrorValidacion(pendiente <= 0 ? 'la retención ya está completa: no queda nada por descontar' : `supera lo que falta descontar de esa retención (${pesosTxt(pendiente)})`);
          };
          if (f.corrige != null) {
            const viejo = deRet.find((d) => d.importe === f.corrige);
            if (!viejo) {
              const ya = deRet.find((d) => d.importe === f.importe);
              if (ya) { usados.add(ya.id); f.estado = 'igual'; continue; }
              throw new ErrorValidacion(`no encontré un descuento ${f.tipo} de ${pesosTxt(f.corrige)} para corregir`);
            }
            limite(viejo.importe);
            usados.add(viejo.id);
            Object.assign(viejo, { importe: f.importe, empresa_id: emp.id, editado_por: quien, editado_en: ahora() });
            f.estado = 'corrige';
            continue;
          }
          const igual = deRet.find((d) => d.importe === f.importe);
          if (igual) { usados.add(igual.id); f.estado = 'igual'; continue; }
          limite(0);
          const id = e.sig++;
          usados.add(id);
          e.descuentos.push({ id, retencion_id: ret.id, importe: f.importe, tipo: f.tipo, empresa_id: emp.id, descontado_por: quien, fecha: fechaDesc, creado_en: ahora() });
          f.estado = 'nuevo';
        } catch (err) {
          if (!(err instanceof ErrorValidacion)) throw err;
          f.estado = 'error'; f.error = err.message;
        }
      }
      const cuenta = (k) => filas.filter((y) => y.estado === k).length;
      return { periodo: mes, filas, nuevos: cuenta('nuevo'), corrigen: cuenta('corrige'), iguales: cuenta('igual'), errores: cuenta('error'), retencionesNuevas: filas.filter((y) => y.retencionNueva).length };
    };
    if (!datos.aplicar) return plan(structuredClone(estado));
    const previa = plan(structuredClone(estado));
    if (!previa.nuevos && !previa.corrigen) throw new ErrorValidacion('No hay nada nuevo para cargar: todo lo del archivo ya está en el sistema.');
    return modificar((e) => plan(e));
  }
  function leerPesosSuave(t) { try { return /\d/.test(t) && !/%|bpc/i.test(t) ? leerPesos(t, 'x') : null; } catch { return null; } }

  // Una empresa con descuentos no se borra, para no perder el historial.
  function eliminarEmpresa(id) {
    const n = Number(id);
    if (!estado.empresas.some((x) => x.id === n)) throw new ErrorValidacion('La empresa no existe.', 404);
    const usos = estado.descuentos.filter((d) => d.empresa_id === n).length;
    if (usos) throw new ErrorValidacion(`No se puede borrar: tiene ${usos} ${usos === 1 ? 'descuento registrado' : 'descuentos registrados'}.`, 409);
    return modificar((e) => { e.empresas = e.empresas.filter((x) => x.id !== n); return { ok: true }; });
  }

  function eliminarRetencion(id) {
    const n = Number(id);
    if (!estado.retenciones.some((r) => r.id === n)) throw new ErrorValidacion('La retención no existe.', 404);
    if (estado.descuentos.some((d) => d.retencion_id === n)) throw new ErrorValidacion('No se puede eliminar una retención que ya tiene descuentos.', 409);
    exigirAbierto(estado.retenciones.find((r) => r.id === n).periodo, 'eliminar retenciones');
    return modificar((e) => {
      const r = e.retenciones.find((x) => x.id === n);
      // Si era una copia mensual, que no se vuelva a crear para ese mes.
      const t = r.origen_id && e.retenciones.find((x) => x.id === r.origen_id);
      if (t) t.omitidos = [...(t.omitidos || []), r.periodo];
      // Si era la original, sus copias pasan a ser independientes.
      if (r.mensual) e.retenciones.forEach((x) => { if (x.origen_id === n) delete x.origen_id; });
      e.retenciones = e.retenciones.filter((x) => x.id !== n);
      return { ok: true };
    });
  }

  function crearDescuento(datos) {
    const fila = {
      retencion_id: entero(datos.retencion_id, 'la retención'),
      importe: importe(datos.importe),
      tipo: String(datos.tipo || ''),
      empresa_id: entero(datos.empresa_id, 'la empresa donde se retuvo'),
      descontado_por: texto(datos.descontado_por, 'quién hizo el descuento', { max: 80 }),
      fecha: fecha(datos.fecha),
    };
    if (!TIPOS_DESCUENTO.includes(fila.tipo)) throw new ErrorValidacion('Elegí el tipo de descuento.');
    exigirAbierto(fila.fecha.slice(0, 7), 'registrar descuentos');
    if (!estado.empresas.some((x) => x.id === fila.empresa_id)) throw new ErrorValidacion('La empresa elegida no existe.');
    return modificar((e) => {
      // Regla de oro, verificada sobre los datos que se van a guardar.
      const ret = e.retenciones.find((r) => r.id === fila.retencion_id);
      if (!ret) throw new ErrorValidacion('La retención elegida no existe.');
      if (ret.importe_total == null) {
        if (leerRegla(ret.regla).porcentaje == null) throw new ErrorValidacion(`Primero definí el importe total de esta retención (regla: ${ret.regla || 'sin regla'}).`, 409);
        const id = e.sig++; // porcentaje sin tope
        e.descuentos.push({ id, ...fila, creado_en: ahora() });
        return { id };
      }
      const pendiente = ret.importe_total - descontadoDe(e, ret.id);
      if (fila.importe > pendiente) {
        throw new ErrorValidacion(pendiente <= 0
          ? 'Esta retención ya está completa: no queda nada por descontar.'
          : 'El importe supera lo que falta descontar de esta retención. Nunca se puede descontar más que el importe total.', 409);
      }
      const id = e.sig++;
      e.descuentos.push({ id, ...fila, creado_en: ahora() });
      return { id };
    });
  }

  function eliminarDescuento(id) {
    const n = Number(id);
    if (!estado.descuentos.some((d) => d.id === n)) throw new ErrorValidacion('El descuento no existe.', 404);
    exigirAbierto(estado.descuentos.find((d) => d.id === n).fecha.slice(0, 7), 'eliminar descuentos');
    return modificar((e) => { e.descuentos = e.descuentos.filter((d) => d.id !== n); return { ok: true }; });
  }

  // Revisa un respaldo completo antes de aceptarlo (todas las reglas, incluido el tope).
  function validarEstado(e, { tolerante = false } = {}) {
    if (!e || typeof e !== 'object' || !Array.isArray(e.retenciones) || !Array.isArray(e.descuentos)
      || !Array.isArray(e.entidades) || !Array.isArray(e.colaboradores) || !Array.isArray(e.empresas)) {
      throw new ErrorValidacion('El archivo no es un respaldo del Sistema de Retenciones.');
    }
    const ids = new Set();
    for (const lista of [e.entidades, e.colaboradores, e.empresas, e.retenciones, e.descuentos, e.cierres || [], e.pagos || []]) {
      for (const x of lista) {
        if (!Number.isInteger(x.id) || ids.has(x.id)) throw new ErrorValidacion('El respaldo tiene datos dañados (identificadores).');
        ids.add(x.id);
      }
    }
    const ent = new Map(e.entidades.map((x) => [x.id, x]));
    const cols = new Set(e.colaboradores.map((x) => x.id));
    const emps = new Set(e.empresas.map((x) => x.id));
    for (const r of e.retenciones) {
      if (!cols.has(r.colaborador_id) || !ent.has(r.entidad_id) || !(r.importe_total == null ? Boolean(r.regla) : Number.isInteger(r.importe_total) && r.importe_total > 0)) throw new ErrorValidacion('El respaldo tiene una retención con datos dañados.');
      if (ent.get(r.entidad_id).tipo === 'judicial' && !String(r.beneficiario || '').trim()) throw new ErrorValidacion('El respaldo tiene una retención judicial sin beneficiario.');
    }
    const rets = new Map(e.retenciones.map((r) => [r.id, r]));
    for (const d of e.descuentos) {
      if (!rets.has(d.retencion_id) || !emps.has(d.empresa_id) || !(Number.isInteger(d.importe) && d.importe > 0)) throw new ErrorValidacion('El respaldo tiene un descuento con datos dañados.');
    }
    for (const r of tolerante ? [] : e.retenciones) {
      if (r.importe_total != null && descontadoDe(e, r.id) > r.importe_total) throw new ErrorValidacion('El respaldo tiene descuentos que superan el total de una retención.');
    }
    const maxId = Math.max(0, ...ids);
    const limpio = { ...estadoVacio(), ...e, version: VERSION_DATOS, sig: Math.max(Number(e.sig) || 0, maxId + 1) };
    delete limpio.baseNube;
    return limpio;
  }

  // ── Respaldo automático diario ──
  // Todos los días a las 22:00 Vercel guarda sola una copia de cada empresa en el repositorio de datos (api/respaldo-diario.js),
  // en <carpeta de la empresa>respaldos/AAAA-MM-DD.json. Acá se listan, se descargan o se recuperan.
  const carpetaRespaldosAuto = () => `${EMPRESAS_SISTEMA[empresaActual].prefijo}respaldos`;

  async function listarRespaldosAuto() {
    const c = configNube();
    if (!c) return { conectado: false, copias: [] };
    const res = await github(c, 'GET', `/repos/${c.repo}/contents/${carpetaRespaldosAuto()}`);
    if (res.status === 404) return { conectado: true, copias: [] };
    if (!res.ok) throw new ErrorNube(`GitHub respondió ${res.status}.`, res.status);
    const lista = await res.json();
    const copias = (Array.isArray(lista) ? lista : [])
      .filter((x) => x.type === 'file' && /^\d{4}-\d{2}-\d{2}\.json$/.test(x.name))
      .map((x) => ({ fecha: x.name.slice(0, 10), ruta: x.path, tamano: x.size }))
      .sort((a, b) => b.fecha.localeCompare(a.fecha));
    return { conectado: true, copias };
  }

  async function leerRespaldoAuto(fecha) {
    const c = configNube();
    if (!c) throw new ErrorValidacion('Para usar los respaldos automáticos tenés que tener conectado GitHub.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha))) throw new ErrorValidacion('Respaldo no válido.');
    let res;
    try { res = await github(c, 'GET', `/repos/${c.repo}/contents/${carpetaRespaldosAuto()}/${fecha}.json?t=${Date.now()}`, null, 'application/vnd.github.raw+json'); }
    catch (err) { throw new ErrorValidacion(err.message); }
    if (res.status === 404) throw new ErrorValidacion('Ese respaldo ya no está en GitHub.');
    if (!res.ok) throw new ErrorValidacion(`No se pudo traer el respaldo (GitHub respondió ${res.status}).`);
    return res.text();
  }

  async function recuperarRespaldoAuto(fecha) {
    return importarRespaldo(await leerRespaldoAuto(fecha));
  }

  // ── Respaldo ──

  function infoDatos() {
    return {
      local: true,
      modificado: estado.modificado,
      ultimoRespaldo: estado.ultimoRespaldo,
      cantidades: {
        retenciones: estado.retenciones.length, descuentos: estado.descuentos.length,
        colaboradores: estado.colaboradores.length, entidades: estado.entidades.length, empresas: estado.empresas.length,
      },
      ejemplos: Boolean(estado.ejemplos),
      nube: { ...estadoNube, pendiente: Boolean(estado.pendienteNube) },
    };
  }

  async function exportarRespaldo() {
    const copia = { ...structuredClone(estado), sistema: 'Sistema de Retenciones', empresa_sistema: empresaActual, exportado: ahora() };
    delete copia.ultimoRespaldo;
    delete copia.pendienteNube;
    delete copia.baseNube;
    const blob = new Blob([JSON.stringify(copia, null, 1)], { type: 'application/json' });
    await modificarSinMarca((e) => { e.ultimoRespaldo = ahora(); });
    return blob;
  }

  async function modificarSinMarca(fn) {
    const copia = structuredClone(estado);
    fn(copia);
    await guardarEstado(copia);
    estado = copia;
  }

  async function importarRespaldo(textoArchivo) {
    let datos;
    try { datos = JSON.parse(textoArchivo); } catch { throw new ErrorValidacion('El archivo no es un respaldo válido.'); }
    const de = datos && datos.empresa_sistema;
    if (de && de !== empresaActual && EMPRESAS_SISTEMA[de]) throw new ErrorValidacion(`Ese respaldo es de ${EMPRESAS_SISTEMA[de].nombre} y ahora estás en ${EMPRESAS_SISTEMA[empresaActual].nombre}. Cambiá de empresa arriba antes de recuperarlo.`);
    const nuevo = validarEstado(datos);
    delete nuevo.sistema; delete nuevo.exportado; delete nuevo.empresa_sistema;
    nuevo.ultimoRespaldo = ahora();
    nuevo.modificado = ahora();
    nuevo.historial = [...(nuevo.historial || []), entradaHistorial('Respaldo recuperado', 'Se reemplazaron todos los datos por los de un archivo de respaldo')].slice(-MAX_HISTORIAL);
    nuevo.pendienteNube = Boolean(configNube());
    if (estado.baseNube) nuevo.baseNube = estado.baseNube; // así lo borrado o reemplazado también se borra en GitHub
    await guardarEstado(nuevo);
    estado = nuevo;
    programarSubida(0);
    return infoDatos();
  }

  async function borrarTodo() {
    const nuevo = estadoVacio();
    nuevo.modificado = ahora();
    nuevo.historial = [entradaHistorial('Datos borrados', 'Se borraron todos los datos para empezar de cero')];
    nuevo.pendienteNube = Boolean(configNube());
    if (estado.baseNube) nuevo.baseNube = estado.baseNube; // así lo borrado o reemplazado también se borra en GitHub
    await guardarEstado(nuevo);
    estado = nuevo;
    programarSubida(0);
    return infoDatos();
  }

  // ── Datos de ejemplo ──

  function estadoConEjemplos() {
    const e = estadoVacio();
    e.ejemplos = true;
    const mes = (desp) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + desp); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
    const actual = mes(0); const anterior = mes(-1);
    const nuevoId = () => e.sig++;
    const ent = (nombre, tipo) => { const id = nuevoId(); e.entidades.push({ id, nombre, tipo }); return id; };
    const col = (ci, nombre) => { const id = nuevoId(); e.colaboradores.push({ id, cedula: ci, nombre }); return id; };
    const emp = (nombre) => { const id = nuevoId(); e.empresas.push({ id, nombre }); return id; };
    const juzgado = ent('Juzgado de Familia N° 2', 'judicial');
    const electro = ent('Electrohogar SA', 'comercial');
    const anda = ent('ANDA', 'comercial');
    const juan = col('11111111', 'Juan Pérez');
    const ana = col('22222222', 'Ana Gómez');
    const central = emp('Operativa Central'); const norte = emp('Sucursal Norte'); emp('Sucursal Este');
    const ret = (c, en, p, total, concepto, expediente, beneficiario) => {
      const id = nuevoId();
      e.retenciones.push({ id, colaborador_id: c, entidad_id: en, periodo: p, importe_total: total, concepto, expediente, beneficiario, cargado_por: 'Administración', creado_en: ahora() });
      return id;
    };
    const desc = (r, imp, tipo, empresa, f) => e.descuentos.push({ id: nuevoId(), retencion_id: r, importe: imp, tipo, empresa_id: empresa, descontado_por: 'Liquidación', fecha: f, creado_en: ahora() });
    const r1 = ret(juan, anda, actual, 200000, 'Préstamo ANDA', '', null);
    const r2 = ret(ana, juzgado, actual, 850000, 'Pensión alimenticia', 'IUE 2-12345/2025', 'María Gómez');
    const r3 = ret(juan, electro, actual, 450000, 'Cuota crédito', '', null);
    const r4 = ret(ana, anda, anterior, 150000, 'Préstamo ANDA', '', null);
    const r5 = ret(juan, juzgado, anterior, 600000, 'Pensión alimenticia', 'IUE 2-9876/2024', 'Lucía Pérez');
    desc(r1, 2000, '1Q', central, `${actual}-15`);
    desc(r2, 425000, '1Q', central, `${actual}-15`);
    desc(r3, 150000, '1Q', norte, `${actual}-15`);
    desc(r4, 75000, '1Q', central, `${anterior}-15`);
    desc(r4, 75000, '2Q', central, `${anterior}-28`);
    desc(r5, 300000, '1Q', central, `${anterior}-15`);
    desc(r5, 300000, '2Q', norte, `${anterior}-28`);
    e.modificado = ahora();
    return e;
  }

  // ── Exportación (Excel sin compresión + CSV) ──

  const TIPO_TXT = { judicial: 'Judicial', comercial: 'Comercial', otros: 'Otros descuentos' };

  function csv(columnas, filas) {
    const celda = (v, col) => {
      if (v == null) return '';
      if (col.tipo === 'moneda' && typeof v === 'number') return (v / 100).toFixed(2).replace('.', ',');
      const s = String(v);
      return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lineas = [columnas.map((c) => celda(c.titulo, {})).join(';')];
    for (const f of filas) {
      const valores = Array.isArray(f) ? f : f.celdas;
      lineas.push(columnas.map((c, i) => celda(valores[i], c)).join(';'));
    }
    return new Blob(['﻿' + lineas.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  }

  const TABLA_CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = TABLA_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

  function zip(archivos) {
    const enc = new TextEncoder();
    const partes = []; const centrales = []; let offset = 0;
    for (const { nombre, texto: contenido } of archivos) {
      const n = enc.encode(nombre); const datos = enc.encode(contenido); const crc = crc32(datos);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
      local.setUint16(12, 0x21, true); local.setUint32(14, crc, true); local.setUint32(18, datos.length, true); local.setUint32(22, datos.length, true); local.setUint16(26, n.length, true);
      partes.push(local.buffer, n, datos);
      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true); central.setUint16(4, 20, true); central.setUint16(6, 20, true); central.setUint16(8, 0x0800, true);
      central.setUint16(14, 0x21, true); central.setUint32(16, crc, true); central.setUint32(20, datos.length, true); central.setUint32(24, datos.length, true);
      central.setUint16(28, n.length, true); central.setUint32(42, offset, true);
      centrales.push(central.buffer, n);
      offset += 30 + n.length + datos.length;
    }
    const tamDir = centrales.reduce((a, b) => a + b.byteLength, 0);
    const fin = new DataView(new ArrayBuffer(22));
    fin.setUint32(0, 0x06054b50, true); fin.setUint16(8, archivos.length, true); fin.setUint16(10, archivos.length, true);
    fin.setUint32(12, tamDir, true); fin.setUint32(16, offset, true);
    return new Blob([...partes, ...centrales, fin.buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  const xml = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const columna = (i) => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

  const ESTILOS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot; #,##0.00"/></numFmts><fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF1F6F68"/><name val="Calibri"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2F8F86"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDF1D8"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="2" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  function xlsx({ hoja, titulo, subtitulo, columnas, filas }) {
    const filasXml = []; let nFila = 0;
    const fila = (celdas) => { nFila += 1; filasXml.push(`<row r="${nFila}">${celdas.join('')}</row>`); };
    const cT = (ref, v, s = 0) => `<c r="${ref}" t="inlineStr"${s ? ` s="${s}"` : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    const cN = (ref, v, s = 0) => `<c r="${ref}"${s ? ` s="${s}"` : ''}><v>${v}</v></c>`;
    fila([cT('A1', titulo, 5)]); fila([cT('A2', subtitulo)]); fila([]);
    const enc = nFila + 1;
    fila(columnas.map((c, i) => cT(`${columna(i)}${enc}`, c.titulo, 1)));
    for (const f of filas) {
      const valores = Array.isArray(f) ? f : f.celdas; const negrita = !Array.isArray(f) && f.negrita; const r = nFila + 1;
      fila(columnas.map((c, i) => {
        const v = valores[i]; const ref = `${columna(i)}${r}`;
        if (v == null || v === '') return negrita ? cT(ref, '', 3) : '';
        if (c.tipo === 'moneda' && typeof v === 'number') return cN(ref, (v / 100).toFixed(2), negrita ? 4 : 2);
        return cT(ref, v, negrita ? 3 : 0);
      }).filter(Boolean));
    }
    const ult = columna(columnas.length - 1);
    const nombreHoja = xml(hoja);
    const hojaXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${enc}" topLeftCell="A${enc + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columnas.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.ancho || 16}" customWidth="1"/>`).join('')}</cols><sheetData>${filasXml.join('')}</sheetData><autoFilter ref="A${enc}:${ult}${Math.max(nFila, enc)}"/></worksheet>`;
    return zip([
      { nombre: '[Content_Types].xml', texto: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
      { nombre: '_rels/.rels', texto: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { nombre: 'xl/workbook.xml', texto: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${nombreHoja}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${nombreHoja}'!$A$${enc}:$${ult}$${Math.max(nFila, enc)}</definedName></definedNames></workbook>` },
      { nombre: 'xl/_rels/workbook.xml.rels', texto: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { nombre: 'xl/styles.xml', texto: ESTILOS },
      { nombre: 'xl/worksheets/sheet1.xml', texto: hojaXml },
    ]);
  }

  // ── Ejemplo de planilla para "Importar planilla de Excel" ──
  // Mismo formato que espera el importador: fila de títulos con Nombre, Cédula y una columna por cooperativa o ANDA.
  // La hoja se llama como el mes, así al subirla se elige sola.
  function armarEjemploPlanilla(f) {
    const mes = periodo(f.mes || (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })());
    const nombreHoja = nombreMesTxt(mes).replace(/^./, (c) => c.toUpperCase());
    const entidades = ['COPAC', 'COMAG', 'HORIZONTE', 'VERDE', 'CINTEPA', 'COPOL', 'ACAC', 'ANDA'];
    const fila = (nombre, ci, valores) => [nombre, ci, ...entidades.map((x) => valores[x] ?? '')];
    return {
      hoja: nombreHoja,
      titulo: `Retenciones de cooperativas y ANDA · ${nombreHoja}`,
      subtitulo: 'Ejemplo: una fila por persona con su cédula. En cada columna poné el importe del mes (o "1,5 BPC", o "10% del líquido"); dejá vacío lo que no corresponda. Borrá estas filas de ejemplo y cargá las tuyas.',
      columnas: [{ titulo: 'Nombre', ancho: 30 }, { titulo: 'Cédula', ancho: 14 }, ...entidades.map((x) => ({ titulo: x, tipo: 'moneda', ancho: 13 }))],
      filas: [
        fila('Juan Ejemplo', '1.234.567-2', { COPAC: 250000, ANDA: 185050 }),
        fila('María Ejemplo', '2.345.678-3', { COMAG: '10% del líquido', VERDE: '1,5 BPC' }),
      ],
    };
  }

  // ── Personas con retención en el mes ──
  // Una fila por persona (sin repetir) con documento, nombre y tipo de retención, de las retenciones del mes
  // (tengan o no descuentos cargados). Respeta los filtros de persona, tipo de retención, entidad y búsqueda.
  function armarPersonasDescuento(f) {
    if (!f.mes) throw new ErrorValidacion('Elegí el mes para exportar.');
    const mes = periodo(f.mes);
    const filas0 = filtrarTexto(listarRetenciones({ periodo: mes, tipo: f.tipo_retencion, entidad_id: f.entidad_id, colaborador_id: f.colaborador_id }),
      f.q, (x) => [x.colaborador, x.cedula, x.entidad, x.concepto, x.beneficiario]);
    // Si tiene retenciones de varios tipos, van todos en la misma celda.
    const personas = new Map();
    const ORDEN_TIPO = ['judicial', 'comercial', 'otros'];
    for (const r of filas0) {
      if (!personas.has(r.cedula)) personas.set(r.cedula, { nombre: r.colaborador, tipos: new Set(), judiciales: [] });
      personas.get(r.cedula).tipos.add(r.tipo);
      if (r.tipo === 'judicial') personas.get(r.cedula).judiciales.push(r);
    }
    // Detalle de lo judicial: porcentaje y sobre qué (nominal o líquido), cantidad de BPC o monto en pesos.
    // Si tiene más de una judicial, los valores van juntos en la misma celda separados por " + ".
    const detalleJudicial = (js) => {
      const pct = []; const base = []; const bpc = []; const monto = [];
      for (const r of js) {
        if (r.porcentaje != null) {
          pct.push(`${String(r.porcentaje).replace('.', ',')}%`);
          base.push(r.base === 'nominal' ? 'Nominal' : r.base === 'liquido' ? 'Líquido' : 'Sin indicar');
        }
        const b = String(r.regla || '').match(/(\d+(?:[.,]\d+)?)\s*bpc/i);
        if (b) bpc.push(b[1].replace('.', ','));
        if (r.importe_total != null) monto.push(r.importe_total);
      }
      const unir = (xs) => [...new Set(xs)].join(' + ');
      return [unir(pct), base.length > 1 && new Set(base).size === 1 ? base[0] : unir(base), unir(bpc),
        monto.length === 1 ? monto[0] : monto.map((v) => pesosTxt(v)).join(' + ')];
    };
    const [a, m] = mes.split('-');
    if (!personas.size) throw new ErrorValidacion(`No hay retenciones en ${m}/${a} con esos filtros.`);
    const filas = [...personas].sort((x, y) => x[1].nombre.localeCompare(y[1].nombre, 'es'))
      .map(([ci, p]) => [ci, p.nombre, [...p.tipos].sort((x, y) => ORDEN_TIPO.indexOf(x) - ORDEN_TIPO.indexOf(y)).map((t) => TIPO_TXT[t] || t).join(', '), ...detalleJudicial(p.judiciales)]);
    const columnas = [{ titulo: 'Documento', ancho: 14 }, { titulo: 'Nombre y apellido', ancho: 40 }, { titulo: 'Tipo de retención', ancho: 28 },
      { titulo: '% judicial', ancho: 11 }, { titulo: 'Nominal o líquido', ancho: 16 }, { titulo: 'Cantidad de BPC', ancho: 15 }, { titulo: 'Monto judicial', tipo: 'moneda', ancho: 16 }];
    return { columnas, filas, hoja: 'Personas', titulo: `Personas con retención en ${m}/${a}`, subtitulo: `${filas.length} ${filas.length === 1 ? 'persona' : 'personas'} · Generado el ${new Date().toLocaleString('es-UY')}` };
  }

  // ── Archivo para Mi Dinero ──
  // Planilla de pagos masivos de Mi Dinero, con las judiciales que se cobran por Mi Dinero y todavía no se pagaron.
  // Mismo formato que el ejemplo del banco: una sola hoja, encabezado en la fila 1, sin títulos.
  const esMiDinero = (x) => /^mi\s*dinero$/i.test(String(x.banco || '').trim());

  function partirNombre(completo) {
    const p = String(completo || '').trim().split(/\s+/).filter(Boolean);
    if (p.length <= 1) return { nombre: p[0] || '', apellido: '' };
    if (p.length === 2) return { nombre: p[0], apellido: p[1] };
    // "Nombre Segundo Apellido" o "Nombre Segundo Apellido1 Apellido2": nombre y primer apellido, como en el ejemplo.
    return { nombre: p[0], apellido: p[2] };
  }

  function itemsMiDinero(f = {}) {
    const d = listarPagos({ periodo: f.periodo });
    const elegidos = f.items ? new Set(String(f.items).split(',').filter(Boolean)) : null;
    const filas = [];
    for (const g of d.grupos.filter((y) => y.tipo === 'judicial')) {
      for (const x of g.detalle) {
        if (x.pago || x.sin_beneficiario || !esMiDinero(x)) continue;
        if (elegidos && !elegidos.has(`${x.retencion_id}|${x.mes_origen}`)) continue;
        filas.push(x);
      }
    }
    return { mes: d.mes, filas: filas.sort((a, b) => a.beneficiario.localeCompare(b.beneficiario, 'es')) };
  }

  const ESTILOS_MD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="###0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  // Días desde 1899-12-30, que es como Excel guarda las fechas.
  const serialExcel = (iso) => { const [a, m, d] = String(iso).split('-').map(Number); return Math.round((Date.UTC(a, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000); };

  function archivoMiDinero(f = {}) {
    const fechaAcred = /^\d{4}-\d{2}-\d{2}$/.test(f.fecha || '') ? f.fecha
      : (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
    const { filas } = itemsMiDinero(f);
    if (!filas.length) throw new ErrorValidacion('No hay judiciales de Mi Dinero pendientes de pago para armar el archivo.');
    const columnas = [['Nombre', 17], ['Apellido', 10.6], ['País del Documento', 17.25], ['Tipo Documento', 14.75], ['Documento', 11.5], ['Tipo Pago', 10.6],
      ['Moneda', 9.25], ['Importe', 9.1], ['Fecha Acreditación', 16.6], ['Destino Recarga', 14.75], ['Referencia', 24.25]];
    const cT = (ref, v, s = 0) => `<c r="${ref}" t="inlineStr"${s ? ` s="${s}"` : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    const cN = (ref, v, s = 3) => `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
    const filasXml = [`<row r="1">${columnas.map(([t], i) => cT(`${columna(i)}1`, t, 1)).join('')}</row>`];
    const fecha = serialExcel(fechaAcred);
    filas.forEach((x, k) => {
      const r = k + 2;
      const { nombre, apellido } = partirNombre(x.beneficiario);
      const doc = String(x.beneficiario_doc || x.cuenta || '').replace(/\D/g, '');
      const celdas = [cT(`A${r}`, nombre), cT(`B${r}`, apellido), cN(`C${r}`, 858), cN(`D${r}`, 1),
        doc ? cN(`E${r}`, doc) : cT(`E${r}`, ''), cN(`F${r}`, 1), cN(`G${r}`, 1), cN(`H${r}`, (x.importe / 100).toFixed(2), 4),
        cN(`I${r}`, fecha, 2), cN(`J${r}`, 1), cT(`K${r}`, 'Retenciones Judiciales MD')];
      filasXml.push(`<row r="${r}">${celdas.join('')}</row>`);
    });
    const hoja = 'exportaci_n_de_pagos_de_bancos_';
    const hojaXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><cols>${columnas.map(([, w], i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${filasXml.join('')}</sheetData></worksheet>`;
    return zip([
      { nombre: '[Content_Types].xml', texto: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
      { nombre: '_rels/.rels', texto: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { nombre: 'xl/workbook.xml', texto: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${hoja}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
      { nombre: 'xl/_rels/workbook.xml.rels', texto: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { nombre: 'xl/styles.xml', texto: ESTILOS_MD },
      { nombre: 'xl/worksheets/sheet1.xml', texto: hojaXml },
    ]);
  }

  function textoFiltros(f) {
    const p = [];
    if (f.periodo) p.push(`Período ${f.periodo}`);
    if (f.tipo) p.push(TIPO_TXT[f.tipo] || f.tipo);
    if (f.tipo_descuento) p.push(`Tipo de descuento ${f.tipo_descuento}`);
    if (f.empresa_id) p.push(`Retenido en ${(estado.empresas.find((e) => e.id === Number(f.empresa_id)) || {}).nombre || ''}`);
    if (f.q) p.push(`Búsqueda "${f.q}"`);
    return p.length ? `Filtros: ${p.join(' · ')}` : 'Sin filtros';
  }

  function armarPlanilla(f) {
    // Solo las retenciones del mes elegido: lo de meses anteriores (ya cerrados) no aparece.
    const filas = listarRetenciones(f);
    const columnas = [
      { titulo: 'Período', ancho: 10 }, { titulo: 'Cédula', ancho: 12 }, { titulo: 'Colaborador', ancho: 26 }, { titulo: 'Entidad', ancho: 26 },
      { titulo: 'Tipo', ancho: 11 }, { titulo: 'Concepto', ancho: 24 }, { titulo: 'Expediente / Juzgado', ancho: 22 }, { titulo: 'Beneficiario', ancho: 24 },
      { titulo: 'Doc. beneficiario', ancho: 14 }, { titulo: 'Medio de cobro', ancho: 22 }, { titulo: 'Cuenta / detalle', ancho: 24 },
      { titulo: 'Regla', ancho: 16 }, { titulo: '% a retener', ancho: 11 }, { titulo: 'Sobre', ancho: 10 }, { titulo: 'Total', tipo: 'moneda', ancho: 14 }, { titulo: 'Descontado', tipo: 'moneda', ancho: 14 }, { titulo: 'Falta descontar', tipo: 'moneda', ancho: 15 },
      { titulo: 'Empresas donde se retuvo', ancho: 28 }, { titulo: 'Cargado por', ancho: 16 },
    ];
    const cuerpo = filas.map((x) => [x.periodo, x.cedula, x.colaborador, x.entidad, TIPO_TXT[x.tipo], x.concepto, x.expediente, x.beneficiario || '', x.beneficiario_doc || '', x.beneficiario_cobro || '', x.beneficiario_cuenta || '', x.regla || '', x.porcentaje == null ? '' : `${String(x.porcentaje).replace('.', ',')}%`, x.base === 'nominal' ? 'Nominal' : x.base === 'liquido' ? 'Líquido' : '', x.sin_tope ? 'Sin tope' : x.importe_total == null ? 'A definir' : x.importe_total, x.descontado, x.pendiente == null ? '' : x.pendiente, x.empresas, x.cargado_por]);
    const suma = (k) => filas.reduce((a, x) => a + (x[k] || 0), 0);
    cuerpo.push({ negrita: true, celdas: ['TOTAL', '', `${filas.length} retenciones`, '', '', '', '', '', '', '', '', '', '', '', suma('importe_total'), suma('descontado'), suma('pendiente'), '', ''] });
    return { columnas, filas: cuerpo, titulo: 'Planilla de retenciones', hoja: 'Planilla' };
  }

  // Por entidad acreedora: cada funcionario con lo que tenía para descontar y lo descontado.
  // Banco y número de cuenta del beneficiario. En los depósitos el banco viene al principio de la cuenta ("BROU 0012…").
  function cobroBeneficiario(x) {
    const cuenta = String(x.beneficiario_cuenta || '').trim();
    const medio = x.beneficiario_cobro || '';
    const m = /^dep[oó]sito/i.test(medio) && cuenta.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ][\wÁÉÍÓÚáéíóúÑñ.-]*)\s+(.+)$/);
    return m ? { banco: m[1], cuenta: m[2] } : { banco: medio, cuenta };
  }

  function reportePorEntidad(f) {
    const mes = f.periodo ? periodo(f.periodo) : null;
    const antes = (id) => (mes ? estado.descuentos.filter((d) => d.retencion_id === id && d.fecha.slice(0, 7) < mes).reduce((a, d) => a + d.importe, 0) : 0);
    const grupos = new Map();
    for (const x of listarRetenciones(f)) {
      if (!grupos.has(x.entidad)) grupos.set(x.entidad, { entidad: x.entidad, tipo: x.tipo, filas: [], para_descontar: 0, descontado: 0, falta: 0 });
      const g = grupos.get(x.entidad);
      const previo = x.arrastre ? antes(x.id) : 0;
      const para = x.importe_total == null || x.tope ? null : x.importe_total - previo;
      const desc = (f.tipo_descuento || f.empresa_id ? x.descontado : x.descontado_real) - (f.tipo_descuento || f.empresa_id ? 0 : previo);
      g.filas.push({ id: x.id, cedula: x.cedula, colaborador: x.colaborador, periodo: x.periodo, arrastre: x.arrastre, regla: x.regla, porcentaje: x.porcentaje, base: x.base,
        sin_tope: x.sin_tope, a_definir: x.a_definir, para_descontar: para, descontado: desc, falta: x.pendiente,
        beneficiario: x.beneficiario || '', beneficiario_doc: x.beneficiario_doc || '', ...(x.beneficiario ? cobroBeneficiario(x) : { banco: '', cuenta: '' }) });
      g.para_descontar += para || 0; g.descontado += desc; g.falta += x.pendiente || 0;
    }
    const lista = [...grupos.values()].sort((a, b) => a.entidad.localeCompare(b.entidad, 'es'));
    lista.forEach((g) => g.filas.sort((a, b) => a.colaborador.localeCompare(b.colaborador, 'es')));
    return { grupos: lista, para_descontar: lista.reduce((a, g) => a + g.para_descontar, 0), descontado: lista.reduce((a, g) => a + g.descontado, 0), falta: lista.reduce((a, g) => a + g.falta, 0) };
  }

  function armarPorEntidad(f) {
    const rep = reportePorEntidad(f);
    const columnas = [
      { titulo: 'Entidad acreedora', ancho: 26 }, { titulo: 'Cédula', ancho: 12 }, { titulo: 'Nombre y apellido', ancho: 30 },
      { titulo: 'Período', ancho: 10 }, { titulo: 'Para descontar', tipo: 'moneda', ancho: 15 }, { titulo: 'Regla', ancho: 16 },
      { titulo: 'Descontado', tipo: 'moneda', ancho: 14 }, { titulo: 'Falta', tipo: 'moneda', ancho: 14 },
      { titulo: 'Beneficiario', ancho: 28 }, { titulo: 'Doc. beneficiario', ancho: 14 }, { titulo: 'Banco / medio de cobro', ancho: 20 }, { titulo: 'N° de cuenta', ancho: 20 },
    ];
    const cuerpo = [];
    for (const g of rep.grupos) {
      for (const x of g.filas) {
        cuerpo.push([g.entidad, x.cedula, x.colaborador, x.periodo + (x.arrastre ? ' (saldo)' : ''),
          x.para_descontar == null ? (x.regla || 'A definir') : x.para_descontar, x.regla || '', x.descontado, x.falta == null ? '' : x.falta,
          x.beneficiario, x.beneficiario_doc, x.banco, x.cuenta]);
      }
      cuerpo.push({ negrita: true, celdas: [`Subtotal ${g.entidad}`, '', `${g.filas.length} ${g.filas.length === 1 ? 'funcionario' : 'funcionarios'}`, '', g.para_descontar, '', g.descontado, g.falta, '', '', '', ''] });
    }
    cuerpo.push({ negrita: true, celdas: ['TOTAL', '', '', '', rep.para_descontar, '', rep.descontado, rep.falta, '', '', '', ''] });
    return { columnas, filas: cuerpo, titulo: 'Retenciones por entidad acreedora', hoja: 'Por entidad' };
  }

  function armarAbonar(f) {
    const rep = reporteAbonar(f);
    const porEntidad = rep.agrupar === 'entidad';
    const columnas = [
      { titulo: porEntidad ? 'Entidad' : 'Beneficiario', ancho: 28 }, { titulo: 'Tipo', ancho: 11 }, { titulo: 'Cédula', ancho: 12 }, { titulo: 'Colaborador', ancho: 26 },
      { titulo: porEntidad ? 'Beneficiario' : 'Entidad', ancho: 26 }, { titulo: 'Concepto', ancho: 24 }, { titulo: 'Expediente / Juzgado', ancho: 22 }, { titulo: 'Período', ancho: 10 },
      { titulo: 'Doc. beneficiario', ancho: 14 }, { titulo: 'Medio de cobro', ancho: 22 }, { titulo: 'Cuenta / detalle', ancho: 24 },
      { titulo: 'A abonar', tipo: 'moneda', ancho: 15 },
    ];
    const cuerpo = [];
    for (const g of rep.grupos) {
      for (const x of g.detalle) cuerpo.push([g.grupo, TIPO_TXT[x.tipo], x.cedula, x.colaborador, porEntidad ? (x.beneficiario || '') : x.entidad, x.concepto, x.expediente, x.periodo, x.beneficiario_doc || '', x.beneficiario_cobro || '', x.beneficiario_cuenta || '', x.descontado]);
      cuerpo.push({ negrita: true, celdas: [`Subtotal ${g.grupo}`, '', '', `${g.ordenes} ${g.ordenes === 1 ? 'orden' : 'órdenes'}`, '', '', '', '', '', '', '', g.abonar] });
    }
    cuerpo.push({ negrita: true, celdas: ['TOTAL A ABONAR', '', '', '', '', '', '', '', '', '', '', rep.total] });
    return { columnas, filas: cuerpo, titulo: `A abonar por ${porEntidad ? 'entidad' : 'beneficiario'}`, hoja: 'A abonar' };
  }

  // ── Enrutador: mismas rutas que el servidor ──

  async function manejar(metodo, rutaCompleta, cuerpo) {
    await iniciar();
    await crearMensuales();
    const url = new URL(rutaCompleta, 'http://local');
    const ruta = url.pathname.replace(/\/+$/, '');
    const f = Object.fromEntries([...url.searchParams].filter(([, v]) => v));
    let m;
    if (metodo === 'GET') {
      if (ruta === '/api/catalogos') return catalogos();
      if (ruta === '/api/entidades') return listarEntidades();
      if (ruta === '/api/colaboradores') return listarColaboradores();
      if (ruta === '/api/empresas') return listarEmpresas();
      if (ruta === '/api/retenciones') return listarRetenciones(f);
      if (ruta === '/api/descuentos') return listarDescuentos(f);
      if (ruta === '/api/mes-de-trabajo') return { mes: mesDeTrabajo() };
      if (ruta === '/api/panel') return panel(f.periodo || new Date().toISOString().slice(0, 7));
      if (ruta === '/api/reportes/planilla') return listarRetenciones(f);
      if (ruta === '/api/reportes/abonar') return reporteAbonar(f);
      if (ruta === '/api/reportes/entidades') return reportePorEntidad(f);
      if (ruta === '/api/reportes/sin-beneficiario') return reporteSinBeneficiario(f);
      if (ruta === '/api/datos') return infoDatos();
      if (ruta === '/api/historial') { await exigirPerfil(['admin'], SOLO_ADMIN_HISTORIAL); return listarHistorial(f); }
      if (ruta === '/api/pagos') return listarPagos(f);
      if ((m = ruta.match(/^\/api\/pagos\/(\d+)\/comprobante(?:\/(\d+))?$/))) return verComprobante(m[1], m[2] || 0);
      if (ruta === '/api/constancia') return constancia(f);
    }
    registroPendiente = metodo === 'GET' ? null : (() => { try { return describir(metodo, ruta, cuerpo || {}); } catch { return null; } })();
    try {
      return await atender(metodo, ruta, cuerpo);
    } finally {
      registroPendiente = null;
    }
  }

  async function atender(metodo, ruta, cuerpo) {
    let m;
    if ((metodo === 'POST' && (ruta === '/api/entidades' || ruta === '/api/empresas')) || (metodo === 'DELETE' && /^\/api\/(empresas|entidades)\//.test(ruta))) {
      await exigirAdmin(ruta.includes('empresas') ? 'agregar o borrar empresas' : 'agregar entidades');
    }
    // La planilla de Excel solo la importan los perfiles Admin y Retenciones.
    if (metodo === 'POST' && ruta === '/api/importar-planilla' && !(await tieneAlgunPerfil(['admin', 'retenciones']))) {
      throw new ErrorValidacion('Solo los perfiles Admin y Retenciones pueden importar la planilla de Excel.', 403);
    }
    if (metodo === 'POST' && ruta === '/api/importar-descuentos' && !(await tieneAlgunPerfil(['admin', 'retenciones', 'descuentos']))) {
      throw new ErrorValidacion('Solo los perfiles Admin, Retenciones y Descuento pueden importar descuentos.', 403);
    }
    if (metodo === 'POST' && ruta === '/api/importar' && !(await permisos()).admin) {
      const c = cuerpo || {};
      const ents = new Set(estado.entidades.map((x) => normalizar(x.nombre)));
      const nuevasEnt = (c.retenciones || []).some((x) => !ents.has(normalizar(x.entidad)));
      const nuevasEmp = (c.empresas || []).some((n) => n && !estado.empresas.some((x) => mismoNombre(x.nombre, String(n))));
      if (nuevasEnt || nuevasEmp) throw new ErrorValidacion('El archivo trae empresas o entidades nuevas, y solo el administrador puede agregarlas. Pedile a quien administra que lo importe.', 403);
    }
    if (metodo === 'POST') {
      if (ruta === '/api/cierres') return cerrarMes(cuerpo || {});
      if (ruta === '/api/pagos') return registrarPago(cuerpo || {});
      if ((m = ruta.match(/^\/api\/pagos\/(\d+)\/comprobante$/))) return adjuntarComprobante(m[1], cuerpo || {});
      if (ruta === '/api/entidades') return crearEntidad(cuerpo || {});
      if (ruta === '/api/colaboradores') return crearColaborador(cuerpo || {});
      if (ruta === '/api/empresas') return crearEmpresa(cuerpo || {});
      if (ruta === '/api/retenciones') return crearRetencion(cuerpo || {});
      if (ruta === '/api/descuentos') return crearDescuento(cuerpo || {});
      if (ruta === '/api/importar') return importarRetenciones(cuerpo || {});
      if (ruta === '/api/importar-planilla') return importarPlanilla(cuerpo || {});
      if (ruta === '/api/importar-descuentos') return importarDescuentos(cuerpo || {});
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/importe$/))) return definirImporte(m[1], cuerpo || {});
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/editar$/))) return editarRetencion(m[1], cuerpo || {});
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/baja$/))) return darDeBaja(m[1]);
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)\/beneficiario$/))) return editarBeneficiario(m[1], cuerpo || {});
    }
    if (metodo === 'DELETE') {
      if ((m = ruta.match(/^\/api\/retenciones\/(\d+)$/))) return eliminarRetencion(m[1]);
      if ((m = ruta.match(/^\/api\/descuentos\/(\d+)$/))) return eliminarDescuento(m[1]);
      if ((m = ruta.match(/^\/api\/empresas\/(\d+)$/))) return eliminarEmpresa(m[1]);
      if ((m = ruta.match(/^\/api\/cierres\/(\d{4}-\d{2})$/))) return reabrirMes(m[1]);
      if ((m = ruta.match(/^\/api\/pagos\/(\d+)\/comprobante\/(\d+)$/))) return quitarComprobante(m[1], m[2]);
      if ((m = ruta.match(/^\/api\/pagos\/(\d+)$/))) return anularPago(m[1]);
    }
    throw new ErrorValidacion('Ruta no encontrada.', 404);
  }

  async function descargar(rutaCompleta) {
    await iniciar();
    const url = new URL(rutaCompleta, 'http://local');
    const f = Object.fromEntries([...url.searchParams].filter(([, v]) => v));
    if (url.pathname === '/api/pagos/mi-dinero') return archivoMiDinero(f);
    if (url.pathname === '/api/descuentos/personas') return xlsx(armarPersonasDescuento(f));
    if (url.pathname === '/api/importar-planilla/ejemplo') return xlsx(armarEjemploPlanilla(f));
    if (url.pathname === '/api/historial/excel') { await exigirPerfil(['admin'], SOLO_ADMIN_HISTORIAL); return xlsx(armarHistorial(f)); }
    const rep = url.pathname.endsWith('planilla') ? armarPlanilla(f) : url.pathname.endsWith('entidades') ? armarPorEntidad(f)
      : url.pathname.endsWith('sin-beneficiario') ? armarSinBeneficiario(f) : armarAbonar(f);
    if (f.formato === 'csv') return csv(rep.columnas, rep.filas);
    if (url.pathname.endsWith('sin-beneficiario')) return xlsx({ ...rep, subtitulo: `Todos los meses · Generado el ${new Date().toLocaleString('es-UY')}` });
    return xlsx({ ...rep, subtitulo: `${textoFiltros(f)} · Generado el ${new Date().toLocaleString('es-UY')}` });
  }

  window.backendLocal = {
    ErrorValidacion,
    cuenta, crearCuenta, ingresar, cambiarContrasena, olvideContrasena, salir,
    manejar,
    descargar,
    exportarRespaldo: async () => { await iniciar(); return exportarRespaldo(); },
    importarRespaldo: async (t) => { await iniciar(); return importarRespaldo(t); },
    listarRespaldosAuto: async () => { await iniciar(); return listarRespaldosAuto(); },
    descargarRespaldoAuto: async (fecha) => { await iniciar(); return new Blob([await leerRespaldoAuto(fecha)], { type: 'application/json' }); },
    recuperarRespaldoAuto: async (fecha) => { await iniciar(); return recuperarRespaldoAuto(fecha); },
    borrarTodo: async () => { await iniciar(); return borrarTodo(); },
    conectarNube: async (repo, token, modo) => { await iniciar(); return conectarNube(repo, token, modo); },
    desconectarNube,
    cambiarClaveNube: async (token) => { await iniciar(); return cambiarClaveNube(token); },
    empresaSistema, cambiarEmpresa, leerAccesos, guardarAccesos, copiarCatalogos,
    servidor, permisos, configurarAdmin, ingresarAdmin, salirAdmin, restablecerAdmin, usuariosPerfiles, asignarPerfil,
    guardarEnNubeAhora: async () => { await iniciar(); if (estado.pendienteNube) { if (subiendo) await subiendo; await subirAhora(); } else { await sincronizarAlAbrir(); } return estadoNube; },
    estadoNube: () => estadoNube,
  };
})();
