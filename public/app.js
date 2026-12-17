'use strict';

/* Sistema de Control de Retenciones · pantallas (sin frameworks) */

const $app = document.getElementById('app');
const MENSAJE_FALLA = 'No pudimos cargar la información. Tus datos están a salvo.';

// ── Formatos es-UY ──

const fmtMoneda = new Intl.NumberFormat('es-UY', { style: 'currency', currency: 'UYU' });
const moneda = (centesimos) => fmtMoneda.format((centesimos || 0) / 100);
const fmtNumero = new Intl.NumberFormat('es-UY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numeroPlano = (centesimos) => fmtNumero.format((centesimos || 0) / 100);

function nombreMes(periodo) {
  if (!periodo) return '';
  const [a, m] = periodo.split('-').map(Number);
  const txt = new Date(a, m - 1, 1).toLocaleDateString('es-UY', { month: 'long', year: 'numeric' });
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}
const mesCorto = (periodo) => {
  const [a, m] = periodo.split('-').map(Number);
  return new Date(a, m - 1, 1).toLocaleDateString('es-UY', { month: 'short', year: 'numeric' }).replace('.', '');
};
const fecha = (iso) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
// Cédula solo con números, sin puntos ni guion (ej.: 44361220).
const cedula = (ci) => String(ci || '').replace(/\D/g, '');
const hoy = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const mesActual = () => hoy().slice(0, 7);

// Acepta "2.000", "2000", "2.000,50", "2000,5", "2000.50". Devuelve centésimos o NaN.
function leerImporte(texto) {
  let s = String(texto || '').trim().replace(/\$|\s|UYU/gi, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normalizarTxt = (t) => String(t || '').trim().toLowerCase();
const tipoTxt = { judicial: 'Judicial', comercial: 'Comercial', otros: 'Otros descuentos' };
const etiquetaTipo = (tipo) => `<span class="etiqueta-tipo ${esc(tipo)}">${tipoTxt[tipo] || esc(tipo)}</span>`;

// Recordar quién carga (solo comodidad local; si el navegador no deja, no pasa nada).
const recordar = {
  leer(clave) { try { return localStorage.getItem('ret.' + clave) || ''; } catch { return ''; } },
  guardar(clave, valor) { try { localStorage.setItem('ret.' + clave, valor); } catch { /* sin almacenamiento */ } },
};

// ── Comunicación con el servidor ──

class ErrorConexion extends Error { constructor() { super(MENSAJE_FALLA); } }

// En la versión de archivo único no hay servidor: las mismas rutas las atiende el motor local.
const LOCAL = Boolean(window.backendLocal);

async function apiLocal(ruta, metodo, cuerpo) {
  try {
    return await window.backendLocal.manejar(metodo, ruta, cuerpo ? JSON.parse(JSON.stringify(cuerpo)) : undefined);
  } catch (err) {
    if (err instanceof window.backendLocal.ErrorValidacion) {
      const e = new Error(err.message);
      e.validacion = true;
      throw e;
    }
    console.error(err);
    throw new ErrorConexion();
  }
}

async function api(ruta, { metodo = 'GET', cuerpo } = {}) {
  if (LOCAL) return apiLocal(ruta, metodo, cuerpo);
  let res;
  try {
    res = await fetch(ruta, {
      method: metodo,
      headers: cuerpo ? { 'Content-Type': 'application/json' } : {},
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new ErrorConexion();
  }
  let datos = null;
  try { datos = await res.json(); } catch { /* respuesta no JSON */ }
  if (res.status >= 500 || datos === null) throw new ErrorConexion();
  if (!res.ok) {
    const e = new Error(datos.error || 'No se pudo completar la operación.');
    e.validacion = true;
    throw e;
  }
  return datos;
}

async function descargarArchivo(url, nombre) {
  let blob;
  if (LOCAL) {
    try { blob = await window.backendLocal.descargar(url); } catch (e) {
      if (e instanceof window.backendLocal.ErrorValidacion) { const x = new Error(e.message); x.validacion = true; throw x; }
      console.error(e); throw new ErrorConexion();
    }
  } else {
    let res;
    try { res = await fetch(url, { cache: 'no-store' }); } catch { throw new ErrorConexion(); }
    if (!res.ok) throw new ErrorConexion();
    blob = await res.blob();
  }
  guardarBlob(blob, nombre);
}

function guardarBlob(blob, nombre) {
  const enlace = document.createElement('a');
  enlace.href = URL.createObjectURL(blob);
  enlace.download = nombre;
  document.body.appendChild(enlace);
  enlace.click();
  setTimeout(() => { URL.revokeObjectURL(enlace.href); enlace.remove(); }, 1000);
}

// ── Avisos y fallas ──

let temporizadorAviso;
function aviso(texto) {
  const el = document.getElementById('aviso');
  el.textContent = texto;
  el.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { el.hidden = true; }, 3500);
}

function fallaPagina(reintentar) {
  $app.innerHTML = `
    <div class="falla" role="alert">
      <div class="icono" aria-hidden="true">!</div>
      <p>${MENSAJE_FALLA}</p>
      <button class="boton" type="button" id="reintentar">Reintentar</button>
    </div>`;
  document.getElementById('reintentar').addEventListener('click', reintentar);
}

function fallaEnLinea(contenedor, reintentar) {
  contenedor.innerHTML = `
    <div class="falla-en-linea" role="alert">
      <span>${MENSAJE_FALLA}</span>
      <button class="boton chico ambar" type="button">Reintentar</button>
    </div>`;
  contenedor.querySelector('button').addEventListener('click', reintentar);
}

// Ejecuta una carga parcial (p. ej. una tabla) y, si falla, muestra el aviso con Reintentar en su lugar.
async function cargarEn(contenedor, fn) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof ErrorConexion || !e.validacion) fallaEnLinea(contenedor, () => cargarEn(contenedor, fn));
    else contenedor.innerHTML = `<div class="mensaje error">${esc(e.message)}</div>`;
  }
}

// Envío de formularios: valida, muestra errores claros y nunca pierde lo escrito.
function manejarEnvio(form, { enviar, alTerminar }) {
  const zona = form.querySelector('.zona-mensaje');
  const boton = form.querySelector('button[type="submit"]');
  const ejecutar = async () => {
    zona.innerHTML = '';
    boton.disabled = true;
    try {
      await enviar();
      await alTerminar();
    } catch (e) {
      if (e.validacion || e.local) zona.innerHTML = `<div class="mensaje error" role="alert">${esc(e.message)}</div>`;
      else fallaEnLinea(zona, ejecutar);
    } finally {
      boton.disabled = false;
    }
  };
  form.addEventListener('submit', (ev) => { ev.preventDefault(); ejecutar(); });
}

function errorLocal(mensaje) { const e = new Error(mensaje); e.local = true; return e; }

// ── Navegación ──

const estado = { mes: mesActual(), mesElegido: false };

// Solapas que solo ve el administrador (cuando hay clave de administrador).
let permisosActuales = { configurado: false, admin: true };
// Empresa del sistema que se está viendo (AGLH o SHI): cada una tiene sus propios datos.
let empresaSistemaActual = { id: null, nombre: '', disponibles: [] };

const vistas = {
  'solo-admin': async () => {
    $app.innerHTML = `<div class="tarjeta vacio" style="max-width:560px;margin:40px auto;text-align:center">
      <h2 style="justify-content:center">Solo para el administrador</h2>
      <p>Esta solapa la puede ver y modificar solo quien administra el sistema.</p>
      <p class="nota">Si sos el administrador, ingresá tu clave en <a href="#/cuenta">Mi cuenta → Administrador</a>.</p></div>`;
  },
  panel: vistaPanel,
  retenciones: vistaRetenciones,
  descuentos: vistaDescuentos,
  pagos: vistaPagos,
  reportes: vistaReportes,
  empresas: vistaEmpresas,
  colaboradores: vistaColaboradores,
  entidades: vistaEntidades,
  ...(LOCAL ? { respaldo: vistaRespaldo, cuenta: vistaCuenta } : {}),
};

// ── Tema: claro, rosado u oscuro (se recuerda en este navegador) ──
const TEMAS = ['claro', 'rosado', 'oscuro'];
const SIGUIENTE_TEMA = {
  claro: { icono: '✿', titulo: 'Pasar al tema rosado' },
  rosado: { icono: '☾', titulo: 'Pasar a modo oscuro' },
  oscuro: { icono: '☀', titulo: 'Pasar a modo claro' },
};
function leerTema() {
  try { const t = localStorage.getItem('ret.tema'); if (TEMAS.includes(t)) return t; } catch { /* sin almacenamiento */ }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro';
}
const botonTema = document.createElement('button');
botonTema.type = 'button';
botonTema.id = 'boton-tema';
botonTema.className = 'boton-tema';
function aplicarTema(t) {
  document.documentElement.dataset.tema = t;
  botonTema.textContent = SIGUIENTE_TEMA[t].icono;
  botonTema.title = SIGUIENTE_TEMA[t].titulo;
  botonTema.setAttribute('aria-label', botonTema.title);
}
botonTema.addEventListener('click', () => {
  const actual = TEMAS.indexOf(document.documentElement.dataset.tema);
  const t = TEMAS[(actual + 1) % TEMAS.length];
  try { localStorage.setItem('ret.tema', t); } catch { /* sin almacenamiento */ }
  aplicarTema(t);
});
aplicarTema(leerTema());
if (!LOCAL) document.querySelector('.barra-interior').appendChild(botonTema);

if (LOCAL) {
  const pastilla = document.createElement('a');
  pastilla.id = 'estado-nube';
  pastilla.className = 'estado-nube';
  pastilla.href = '#/respaldo';
  pastilla.hidden = true;
  document.querySelector('.barra-interior').appendChild(pastilla);
  const pintarNube = (n) => {
    pastilla.hidden = !n || n.estado === 'apagado';
    if (pastilla.hidden) return;
    pastilla.dataset.estado = n.estado;
    pastilla.textContent = n.estado === 'ok' ? '✓ En GitHub' : n.estado === 'subiendo' ? '↻ Guardando' : '⚠ Sin guardar';
    pastilla.title = n.mensaje || '';
  };
  window.addEventListener('nube-estado', (ev) => pintarNube(ev.detail));
  window.addEventListener('datos-actualizados', (ev) => {
    const mensaje = (ev.detail && ev.detail.mensaje) || 'Llegaron cambios nuevos de otra persona.';
    const activo = document.activeElement;
    // Solo se espera si la persona está llenando un formulario o escribiendo una búsqueda; el selector de mes del Panel no cuenta.
    const escribiendo = activo && $app.contains(activo) && activo.value && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activo.tagName)
      && (activo.closest('form') || ['text', 'search'].includes(activo.type));
    if (escribiendo || document.querySelector('dialog[open]') || document.querySelector('.en-edicion')) { aviso(`${mensaje} Se van a ver cuando cambies de pantalla.`); return; }
    aviso(mensaje);
    navegar();
  });
  pintarNube(window.backendLocal.estadoNube());

  const selEmpresa = document.createElement('label');
  selEmpresa.id = 'empresa-sistema';
  selEmpresa.className = 'empresa-sistema';
  selEmpresa.hidden = true;
  document.querySelector('.marca').after(selEmpresa);

  const salir = document.createElement('button');
  salir.type = 'button';
  salir.id = 'boton-salir';
  salir.className = 'boton-salir';
  salir.textContent = 'Salir';
  salir.addEventListener('click', cerrarSesion);
  document.querySelector('.barra-interior').appendChild(botonTema);
  document.querySelector('.barra-interior').appendChild(salir);

  // Se cierra sola la sesión después de 20 minutos sin usar el sistema.
  let ultimoUso = Date.now();
  ['click', 'keydown', 'mousemove', 'touchstart'].forEach((t) => window.addEventListener(t, () => { ultimoUso = Date.now(); }, { passive: true }));
  setInterval(() => {
    if (window.backendLocal.cuenta().desbloqueada && Date.now() - ultimoUso > 20 * 60 * 1000) cerrarSesion();
  }, 30 * 1000);

  const enlace = document.createElement('a');
  enlace.href = '#/respaldo';
  enlace.dataset.seccion = 'respaldo';
  enlace.textContent = 'Respaldo';
  document.getElementById('menu').appendChild(enlace);
  const enlaceCuenta = document.createElement('a');
  enlaceCuenta.href = '#/cuenta';
  enlaceCuenta.dataset.seccion = 'cuenta';
  enlaceCuenta.textContent = 'Mi cuenta';
  document.getElementById('menu').appendChild(enlaceCuenta);
}

// ── Perfiles: qué solapas ve cada uno (Respaldo la ven todos: ahí están la contraseña y GitHub) ──
const PERFILES = {
  admin: { nombre: 'Admin', secciones: null },
  retenciones: { nombre: 'Retenciones', secciones: ['panel', 'retenciones', 'descuentos', 'reportes', 'empresas', 'colaboradores', 'entidades'] },
  descuentos: { nombre: 'Descuento', secciones: ['panel', 'descuentos'] },
  pagos: { nombre: 'Pago', secciones: ['panel', 'descuentos', 'pagos', 'reportes'] },
};
// Pestañas de Reportes que no ve cualquier perfil.
const PESTANAS_REPORTES = { historial: ['admin'] };
// Un usuario puede tener varios perfiles: ve la suma de las solapas de todos.
function misPerfiles() {
  if (!LOCAL) return ['admin'];
  const p = permisosActuales;
  if (Array.isArray(p.perfiles)) return p.perfiles;
  if (p.perfil === undefined) return ['admin'];
  return p.perfil ? [p.perfil] : [];
}
const tienePerfil = (...lista) => misPerfiles().some((x) => lista.includes(x));
function puedeVerPestana(pestana) {
  if (!LOCAL) return true;
  return !PESTANAS_REPORTES[pestana] || tienePerfil(...PESTANAS_REPORTES[pestana]);
}
function puedeVer(seccion) {
  if (!LOCAL || seccion === 'cuenta') return true;
  const mios = misPerfiles();
  // Respaldo (accesos, perfiles, copias, borrar todo) es solo del Admin; los demás tienen "Mi cuenta".
  if (seccion === 'respaldo') return mios.includes('admin');
  if (!mios.length) return seccion === 'panel';
  return mios.some((p) => { const lista = (PERFILES[p] || {}).secciones; return !lista || lista.includes(seccion); });
}

const inicialEmpresa = (n) => esc(String(n || '?').slice(0, 1));

async function cambiarEmpresaA(id) {
  const e = empresaSistemaActual;
  if (id === e.id) return;
  const elegida = e.disponibles.find((x) => x.id === id);
  const nombre = elegida ? elegida.nombre : 'la otra empresa';
  document.getElementById('empresa-sistema').classList.add('cambiando');
  aviso(`Cambiando a ${nombre}…`);
  try {
    await window.backendLocal.cambiarEmpresa(id);
    aviso(`Ahora estás en ${nombre}.`);
    if (location.hash !== '#/panel') location.hash = '#/panel'; else navegar();
  } catch (err) {
    aviso(err instanceof window.backendLocal.ErrorValidacion ? err.message : MENSAJE_FALLA);
  } finally {
    document.getElementById('empresa-sistema').classList.remove('cambiando');
  }
}

function pintarEmpresaSistema() {
  const el = document.getElementById('empresa-sistema');
  if (!el) return;
  const e = empresaSistemaActual;
  el.hidden = !e.id;
  document.title = e.id ? `Control de Retenciones · ${e.nombre}` : 'Control de Retenciones';
  document.documentElement.dataset.empresa = e.id || '';
  if (!e.id) return;
  if (el.dataset.pintada === `${e.id}|${e.disponibles.length}`) return;
  el.dataset.pintada = `${e.id}|${e.disponibles.length}`;
  const varias = e.disponibles.length > 1;
  const chip = (x, extra = '') => `<span class="emp-insignia emp-${esc(x.id)}" aria-hidden="true">${inicialEmpresa(x.nombre)}</span>${extra}`;

  if (!varias) {
    el.innerHTML = `<span class="emp-actual" title="Estás trabajando en ${esc(e.nombre)}">${chip(e)}<span class="emp-textos"><small>Empresa</small><strong>${esc(e.nombre)}</strong></span></span>`;
    return;
  }

  // Botón con la empresa actual; al tocarlo se abre un menú con las empresas a las que puede entrar.
  el.innerHTML = `<button type="button" class="emp-actual emp-boton" aria-haspopup="menu" aria-expanded="false" title="Cambiar de empresa">${chip(e)}<span class="emp-textos"><small>Empresa</small><strong>${esc(e.nombre)}</strong></span><span class="emp-flecha" aria-hidden="true">▾</span></button>
    <div class="emp-menu" role="menu" hidden><p class="emp-menu-titulo">Cambiar de empresa</p>
      ${e.disponibles.map((x) => `<button type="button" role="menuitemradio" aria-checked="${x.id === e.id}" data-emp="${esc(x.id)}">${chip(x)}<span class="emp-textos"><strong>${esc(x.nombre)}</strong><small>${x.id === e.id ? 'Estás trabajando acá' : 'Tocá para entrar'}</small></span>${x.id === e.id ? '<span class="emp-tilde" aria-hidden="true">✓</span>' : ''}</button>`).join('')}</div>`;
  const boton = el.querySelector('.emp-boton');
  const menu = el.querySelector('.emp-menu');
  const abrir = (si) => { menu.hidden = !si; boton.setAttribute('aria-expanded', String(si)); };
  boton.addEventListener('click', (ev) => { ev.stopPropagation(); abrir(menu.hidden); });
  document.addEventListener('click', (ev) => { if (!el.contains(ev.target)) abrir(false); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') abrir(false); });
  menu.querySelectorAll('[data-emp]').forEach((b) => b.addEventListener('click', () => { abrir(false); cambiarEmpresaA(b.dataset.emp); }));
}

let navegacionActual = 0;
let ultimaSeccion = null;
async function navegar() {
  if (LOCAL) {
    const c = window.backendLocal.cuenta();
    document.body.classList.toggle('bloqueado', !c.desbloqueada);
    if (!c.desbloqueada) { pantallaAcceso(c); return; }
    document.getElementById('boton-salir').title = `Cerrar la sesión de ${c.usuario}`;
    empresaSistemaActual = await window.backendLocal.empresaSistema().catch(() => empresaSistemaActual);
    pintarEmpresaSistema();
    if (!empresaSistemaActual.id) {
      document.querySelectorAll('.menu a').forEach((a) => { a.hidden = true; });
      $app.innerHTML = `<div class="encabezado"><div><h1>Sin acceso a ninguna empresa</h1>
        <p>Tu correo todavía no está habilitado para entrar a AGLH ni a SHI. Pedile al administrador que te dé acceso; después recargá la página.</p></div></div>`;
      return;
    }
  }
  const [ruta, consulta = ''] = location.hash.replace(/^#\/?/, '').split('?');
  let seccion = vistas[ruta] ? ruta : 'panel';
  if (LOCAL) {
    permisosActuales = await window.backendLocal.permisos().catch(() => ({ configurado: false, admin: true, perfil: 'admin' }));
    // Cada perfil ve solo sus solapas; agregar o borrar empresas y entidades sigue siendo del administrador.
    document.querySelectorAll('.menu a').forEach((a) => { a.hidden = !puedeVer(a.dataset.seccion); });
    // "Mi cuenta" solo hace falta para quien no ve Respaldo (el Admin tiene todo ahí).
    const linkCuenta = document.querySelector('.menu a[data-seccion="cuenta"]');
    if (linkCuenta) linkCuenta.hidden = puedeVer('respaldo');
    const pastillaNube = document.getElementById('estado-nube');
    if (pastillaNube) pastillaNube.href = puedeVer('respaldo') ? '#/respaldo' : '#/cuenta';
    if (!puedeVer(seccion)) {
      aviso('Tu perfil no tiene acceso a esa solapa.');
      if (location.hash !== '#/panel') { history.replaceState(null, '', '#/panel'); }
      seccion = 'panel';
    }
  }
  document.querySelectorAll('.menu a').forEach((a) => a.classList.toggle('activo', a.dataset.seccion === seccion));
  // Las animaciones de entrada solo se ven al llegar a una pantalla, no cuando se refresca por cambios de otra persona.
  $app.classList.toggle('animar', seccion !== ultimaSeccion); ultimaSeccion = seccion;
  document.getElementById('menu').classList.remove('abierto');
  const id = ++navegacionActual;
  $app.innerHTML = '<p class="cargando">Cargando…</p>';
  try {
    await vistas[seccion](new URLSearchParams(consulta), () => id === navegacionActual);
    if (LOCAL && seccion === 'panel' && !misPerfiles().length && id === navegacionActual) {
      $app.insertAdjacentHTML('afterbegin', `<div class="mensaje error" style="margin-bottom:16px">Todavía no tenés un perfil asignado, por eso solo ves el Panel. Pedile al administrador que te asigne uno (tu usuario es <strong>${esc(permisosActuales.usuario || '')}</strong>).</div>`);
    }
  } catch (e) {
    if (id === navegacionActual) fallaPagina(navegar);
    if (!(e instanceof ErrorConexion)) console.error(e);
  }
}

window.addEventListener('hashchange', navegar);
document.querySelector('.menu-boton').addEventListener('click', (ev) => {
  const menu = document.getElementById('menu');
  const abierto = menu.classList.toggle('abierto');
  ev.currentTarget.setAttribute('aria-expanded', String(abierto));
});

// ── Panel ──

async function vistaPanel(_params, vigente) {
  // Hasta que la persona elija un mes, el Panel abre en el mes más viejo sin cerrar.
  if (!estado.mesElegido) { try { estado.mes = (await api('/api/mes-de-trabajo')).mes || estado.mes; } catch { /* queda el mes de hoy */ } }
  const d = await api(`/api/panel?periodo=${estado.mes}`);
  if (!vigente()) return;
  const avance = d.pactado ? Math.round((d.retenido / d.pactado) * 100) : 0;
  $app.innerHTML = `
    <section class="panel-cabecera">
      <div>
        <h1>Panel de retenciones</h1>
        <p>${esc(nombreMes(d.periodo))} · ${d.ordenes} ${d.ordenes === 1 ? 'orden' : 'órdenes'}, ${d.completas} ${d.completas === 1 ? 'completa' : 'completas'}</p>
        <p class="estado-cierre">${d.cierre
          ? `<span class="etiqueta-tipo cerrado">🔒 Mes cerrado</span> por ${esc(d.cierre.cerrado_por || 'sin usuario')} el ${esc(fecha(d.cierre.fecha))}`
          : '<span class="etiqueta-tipo abierto">Mes abierto</span>'}</p>
      </div>
      <div class="panel-controles">
        <div class="campo">
          <label for="panel-mes">Mes</label>
          <input type="month" id="panel-mes" value="${esc(d.periodo)}" required>
        </div>
        ${d.cierre
          ? '<button class="boton secundario" type="button" id="reabrir-mes">Reabrir mes</button>'
          : d.no_habilitado ? '' : '<button class="boton ambar" type="button" id="cerrar-mes">Cerrar mes</button>'}
      </div>
    </section>

    ${await avisoRespaldo()}
    <section class="indicadores" aria-label="Resumen del mes">
      <div class="indicador ordenes"><div class="titulo">Órdenes</div><div class="valor" data-contar="${d.ordenes}" data-entero>${d.ordenes}</div><div class="detalle">${d.completas} ${d.completas === 1 ? 'completa' : 'completas'}${d.sinTope ? ` · ${d.sinTope} por porcentaje` : ''}${d.aDefinir ? ` · ${d.aDefinir} a definir` : ''}</div></div>
      <div class="indicador pactado"><div class="titulo">Total pactado</div><div class="valor" data-contar="${d.pactado}">${moneda(d.pactado)}</div><div class="detalle">${d.arrastradas ? `Incluye ${moneda(d.saldoAnterior)} que vienen de meses anteriores` : 'Suma de las retenciones del mes'}</div></div>
      <div class="indicador retenido"><div class="titulo">Total retenido</div><div class="valor" data-contar="${d.retenido}">${moneda(d.retenido)}</div>
        <div class="avance-general" title="${avance}% retenido"><span style="width:${Math.min(avance, 100)}%"></span></div></div>
      <div class="indicador disponible"><div class="titulo">Disponible</div><div class="valor" data-contar="${d.disponible}">${moneda(d.disponible)}</div><div class="detalle">Falta descontar${d.sinTope ? ' (sin contar las de porcentaje)' : ''}</div></div>
    </section>

    ${graficosPanel(d)}

    ${d.no_habilitado ? `<div class="mensaje editando">${esc(nombreMes(d.periodo))} todavía no está habilitado: se está trabajando ${esc(nombreMes(d.no_habilitado).toLowerCase())}. Cuando lo cierres, se crean solas las retenciones que se repiten y ya se puede cargar este mes. <button class="boton chico secundario" type="button" data-ir-mes="${esc(d.no_habilitado)}">Ir a ${esc(nombreMes(d.no_habilitado).toLowerCase())}</button></div>` : seccionAvisos(d.avisos)}

    <div class="encabezado"><h2>Órdenes de ${esc(nombreMes(d.periodo).toLowerCase())}</h2>
      <a class="boton secundario" href="#/retenciones">+ Cargar retención</a></div>
    ${d.retenciones.length ? `<div class="ordenes">${d.retenciones.map((r, i) => tarjetaOrden(r).replace('<article ', `<article style="--i:${Math.min(i, 24)}" `)).join('')}</div>`
      : `<div class="tarjeta vacio">No hay retenciones cargadas para este mes.</div>`}`;
  contarIndicadores();

  conectarDefinirImporte($app, navegar);
  conectarDetalle($app, d.retenciones, navegar);
  $app.querySelectorAll('[data-ir-mes]').forEach((b) => b.addEventListener('click', () => { estado.mes = b.dataset.irMes; estado.mesElegido = true; navegar(); }));
  const nombre = nombreMes(d.periodo).toLowerCase();
  const cerrar = document.getElementById('cerrar-mes');
  if (cerrar) cerrar.addEventListener('click', async () => {
    const sinPagar = (d.avisos || []).find((a) => a.clave === 'pagos');
    if (sinPagar) {
      const ir = await confirmar({
        titulo: `Todavía no se puede cerrar ${nombre}`,
        html: `<p>Falta registrar el pago de:</p><ul>${sinPagar.items.map((i) => `<li><strong>${esc(i.texto)}</strong> · ${esc(i.sub)}</li>`).join('')}</ul>
          <p>Cuando estén todos registrados en la pestaña Pagos, vas a poder cerrar el mes.</p>`,
        boton: 'Ir a Pagos',
      });
      if (ir) { mesPagos = d.periodo; location.hash = '#/pagos'; }
      return;
    }
    const pendientes = (d.avisos || []).filter((a) => !['cierre', 'termina-este', 'termina-siguiente'].includes(a.clave) && a.cantidad);
    const ok = await confirmar({
      titulo: `¿Cerrar ${nombre}?`,
      html: `<p>Después de cerrarlo, <strong>nadie va a poder cargar, cambiar ni borrar</strong> retenciones o descuentos de ${esc(nombre)}. Si hace falta, se puede reabrir.</p>
        ${pendientes.length ? `<div class="mensaje error"><strong>Todavía hay pendientes:</strong><ul>${pendientes.map((a) => `<li>${esc(a.titulo)}: ${a.cantidad}</li>`).join('')}</ul></div>` : '<div class="mensaje ok">No hay pendientes para revisar.</div>'}`,
      boton: `Sí, cerrar ${nombre}`,
    });
    if (!ok) return;
    cerrar.disabled = true;
    try {
      await api('/api/cierres', { metodo: 'POST', cuerpo: { mes: d.periodo } });
      estado.mes = d.periodo; estado.mesElegido = true; // se queda mostrando el mes recién cerrado
      aviso(`Listo: ${nombre} quedó cerrado.`);
      navegar();
    } catch (e) { cerrar.disabled = false; aviso(e.validacion ? e.message : MENSAJE_FALLA); }
  });
  const reabrir = document.getElementById('reabrir-mes');
  if (reabrir) reabrir.addEventListener('click', async () => {
    const ok = await confirmar({
      titulo: `¿Reabrir ${nombre}?`,
      html: `<p>Se va a poder cargar, cambiar y borrar de nuevo en ${esc(nombre)}. Queda anotado en el historial con tu usuario.</p>`,
      boton: `Sí, reabrir ${nombre}`,
    });
    if (!ok) return;
    try { await api(`/api/cierres/${d.periodo}`, { metodo: 'DELETE' }); aviso(`${nombreMes(d.periodo)} quedó abierto de nuevo.`); navegar(); }
    catch (e) { aviso(e.validacion ? e.message : MENSAJE_FALLA); }
  });
  document.getElementById('panel-mes').addEventListener('change', (ev) => {
    if (!ev.target.value) return;
    estado.mes = ev.target.value;
    estado.mesElegido = true;
    navegar();
  });
}

// Ventana de confirmación de la página (no depende de los avisos del navegador). Devuelve true si se confirma.
function confirmar({ titulo, html, boton }) {
  return new Promise((resolver) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo confirmar';
    dlg.innerHTML = `<form method="dialog">
      <h2>${esc(titulo)}</h2>
      ${html}
      <div class="acciones"><button class="boton ambar" value="si" id="cf-si">${esc(boton)}</button><button class="boton secundario" value="no" id="cf-no">Cancelar</button></div>
    </form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => { resolver(dlg.returnValue === 'si'); dlg.remove(); });
    dlg.showModal();
    dlg.querySelector('#cf-no').focus();
  });
}

function seccionAvisos(avisos) {
  if (!avisos || !avisos.length) return '<section class="avisos-panel vacio-ok"><span aria-hidden="true">✓</span> No hay pendientes para revisar este mes.</section>';
  return `<section class="avisos-panel" aria-label="Pendientes para revisar">
    <h2>Para revisar</h2>
    <div class="avisos-lista">${avisos.map((a) => `
      <div class="aviso-item ${esc(a.nivel)}">
        <div class="aviso-cabeza"><strong>${esc(a.titulo)}</strong>${a.cantidad ? `<span class="aviso-cant">${a.cantidad}</span>` : ''}</div>
        <p>${esc(a.ayuda)}</p>
        ${a.mes ? `<button class="boton chico secundario" type="button" data-ir-mes="${esc(a.mes)}">Ir a ${esc(nombreMes(a.mes).toLowerCase())}</button>` : ''}
        ${a.items.length ? `<details><summary>Ver ${a.items.length === 1 ? 'cuál' : `cuáles (${a.items.length})`}</summary><ul>
          ${a.items.slice(0, 60).map((i) => `<li>${esc(i.texto)}<span class="sec">${esc(i.sub)}</span></li>`).join('')}
          ${a.items.length > 60 ? `<li class="sec">y ${a.items.length - 60} más…</li>` : ''}</ul></details>` : ''}
      </div>`).join('')}
    </div>
  </section>`;
}

// Anillo con el % retenido de lo pactado y una barra por tipo: lo pactado de ese tipo es el 100%.
// Lo retenido de las de porcentaje y de las deudas con porcentaje máximo no tiene un pactado del mes:
// cuenta en su tipo como pactado y retenido a la vez, así el total de la tarjeta da el Total retenido.
function graficosPanel(d) {
  if (!d.retenciones.length) return '';
  const porcentaje = (ret, pac) => (pac ? Math.max(0, Math.round((ret / pac) * 100)) : 0);
  const tipos = [['comercial', 'Comerciales'], ['judicial', 'Judiciales'], ['otros', 'Otros']];
  const suma = Object.fromEntries(tipos.map(([t]) => [t, { ret: 0, pac: 0 }]));
  for (const r of d.retenciones) {
    const antes = r.arrastre ? r.descontado_antes : 0; // de meses anteriores cuenta solo lo de este mes
    const ret = r.descontado_real - antes;
    const s = suma[r.tipo] || suma.otros;
    s.ret += ret;
    s.pac += r.sin_tope || r.tope ? ret : (r.importe_total || 0) - antes;
  }
  const retPactado = tipos.reduce((a, [t]) => a + suma[t].ret, 0);
  const pacTotal = tipos.reduce((a, [t]) => a + suma[t].pac, 0);
  const pct = Math.min(100, porcentaje(retPactado, pacTotal));
  const filas = tipos.filter(([t]) => suma[t].pac > 0 || suma[t].ret > 0);
  const barra = (clase, nombre, ret, pac) => { const p = porcentaje(ret, pac); return `<div class="b ${clase}"><strong>${nombre}</strong>
        <div class="pista"><span style="width:${Math.min(100, p)}%"></span></div>
        <span class="num"><b class="pct">${p}%</b> ${moneda(ret)} <span class="sec">de ${moneda(pac)}</span></span></div>`; };
  return `<section class="graficos" aria-label="Avance del mes">
    <div class="tarjeta"><h3>Avance de lo pactado</h3><div class="dona-box">
      <div class="dona" style="--pct:${pct}" role="img" aria-label="${pct}% retenido"><div>${pct}%<small>retenido</small></div></div>
      <div class="ley"><span><i class="retenido"></i>Retenido</span><span><i class="falta"></i>Falta</span></div></div></div>
    <div class="tarjeta"><h3>Retenido por tipo (de lo pactado)</h3><div class="barras">
      ${filas.map(([t, nombre]) => barra(t, nombre, suma[t].ret, suma[t].pac)).join('')}
      ${filas.length ? barra('total', 'Total', retPactado, pacTotal) : '<p class="sec">Todavía no hay retenciones con importe este mes.</p>'}</div></div>
  </section>`;
}

// Los totales del Panel cuentan desde cero al entrar.
function contarIndicadores() {
  if (!$app.classList.contains('animar') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const t0 = performance.now(); const dur = 900;
  const els = [...$app.querySelectorAll('[data-contar]')];
  const paso = (t) => {
    const k = Math.min(1, (t - t0) / dur); const e = 1 - Math.pow(1 - k, 3);
    for (const el of els) { const v = Number(el.dataset.contar) * e; el.textContent = el.hasAttribute('data-entero') ? String(Math.round(v)) : moneda(Math.round(v)); }
    if (k < 1) requestAnimationFrame(paso);
  };
  requestAnimationFrame(paso);
}

function tarjetaOrden(r) {
  if (r.sin_tope) return tarjetaPorcentaje(r);
  if (r.tope) return tarjetaDeuda(r);
  if (r.a_definir) return tarjetaADefinir(r);
  const pct = Math.min(100, Math.round((r.descontado_real / r.importe_total) * 100));
  return `
    <article class="orden ${esc(r.tipo)} ${r.completa ? 'es-completa' : ''}">
      <div class="orden-cabecera">
        <div class="orden-persona">${esc(r.colaborador)}
          <span class="sec">CI ${esc(cedula(r.cedula))} · ${esc(r.entidad)}</span>
          ${r.concepto ? `<span class="sec">${esc(r.concepto)}</span>` : ''}
          ${textoBeneficiario(r)}
          ${r.regla && !r.a_definir ? `<span class="sec">Retener ${etiquetaRegla(r)}</span>` : ''}
        </div>
        <div class="orden-etiquetas">${etiquetaTipo(r.tipo)}${r.repite ? '<span class="etiqueta-tipo mensual">Mensual</span>' : ''}${r.tope ? '<span class="etiqueta-tipo mensual">Hasta cancelar</span>' : r.arrastre ? `<span class="etiqueta-tipo arrastre">Viene de ${esc(mesCorto(r.periodo))}</span>` : ''}${r.completa ? '<span class="etiqueta-tipo completa">Completa</span>' : ''}</div>
      </div>
      <div class="barra-avance" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Avance ${pct}%"><span style="width:${pct}%"></span></div>
      <div class="orden-cifras">
        <span>Retenido <strong>${moneda(r.descontado_real)}</strong> de <strong>${moneda(r.importe_total)}</strong> (${pct}%)</span>
        ${r.completa ? '' : `<span class="falta">Falta <strong>${moneda(r.pendiente)}</strong></span>`}
      </div>
      <div class="orden-acciones"><button class="boton chico secundario" type="button" data-detalle="${r.id}">Ver detalle</button>${r.completa ? '' : `<a class="boton chico secundario" href="#/descuentos?retencion=${r.id}">Registrar descuento</a>`}</div>
    </article>`;
}

// Retenciones a las que se les puede cargar un descuento: con saldo, o por porcentaje del mes actual o el anterior.
function abierta(r) {
  if (r.sin_tope) return r.periodo >= mesAnterior();
  return r.pendiente > 0;
}
function mesAnterior() {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function textoPct(r) {
  return `${String(r.porcentaje).replace('.', ',')}% del ${r.base === 'liquido' ? 'líquido' : r.base === 'nominal' ? 'nominal' : '?'}`;
}

// "20% del NOMINAL", bien visible; otras reglas (BPC) como texto.
function etiquetaRegla(r) {
  if (r.porcentaje != null) {
    const pct = String(r.porcentaje).replace('.', ',');
    if (!r.base) return `<span class="etiqueta-pct">${esc(pct)}% · ¿nominal o líquido?</span>`;
    return `<span class="etiqueta-pct ${r.base}">${esc(pct)}% del ${r.base === 'nominal' ? 'NOMINAL' : 'LÍQUIDO'}</span>`;
  }
  return r.regla ? `<span class="etiqueta-regla">${esc(r.regla)}</span>` : '';
}

// Orden por porcentaje: no tiene tope; se carga lo que se logró descontar en cada empresa.
function tarjetaPorcentaje(r) {
  return `
    <article class="orden ${esc(r.tipo)}">
      <div class="orden-cabecera">
        <div class="orden-persona">${esc(r.colaborador)}
          <span class="sec">CI ${esc(cedula(r.cedula))} · ${esc(r.entidad)}</span>
          ${r.concepto ? `<span class="sec">${esc(r.concepto)}</span>` : ''}
          ${textoBeneficiario(r)}
        </div>
        <div class="orden-etiquetas">${etiquetaTipo(r.tipo)}${r.repite ? '<span class="etiqueta-tipo mensual">Mensual</span>' : ''}</div>
      </div>
      <div class="orden-cifras"><span>Retener ${etiquetaRegla(r)}</span></div>
      <div class="orden-cifras"><span>Descontado <strong>${moneda(r.descontado_real)}</strong>${r.cantidad_descuentos ? ` en ${r.cantidad_descuentos} ${r.cantidad_descuentos === 1 ? 'descuento' : 'descuentos'}${r.empresas ? ` (${esc(r.empresas)})` : ''}` : ''}</span></div>
      <div class="orden-acciones"><button class="boton chico secundario" type="button" data-detalle="${r.id}">Ver detalle</button><a class="boton chico secundario" href="#/descuentos?retencion=${r.id}">Registrar descuento</a></div>
    </article>`;
}

// Deuda con porcentaje: cada mes se retiene el porcentaje (como las de porcentaje) y lo retenido baja el saldo de la deuda.
function tarjetaDeuda(r) {
  const delMes = r.descontado_real - (r.descontado_antes || 0);
  const pct = Math.min(100, Math.round((r.descontado_real / r.importe_total) * 100));
  return `
    <article class="orden ${esc(r.tipo)} ${r.completa ? 'es-completa' : ''}">
      <div class="orden-cabecera">
        <div class="orden-persona">${esc(r.colaborador)}
          <span class="sec">CI ${esc(cedula(r.cedula))} · ${esc(r.entidad)}</span>
          ${r.concepto ? `<span class="sec">${esc(r.concepto)}</span>` : ''}
        </div>
        <div class="orden-etiquetas">${etiquetaTipo(r.tipo)}<span class="etiqueta-tipo mensual">Hasta cancelar</span>${r.completa ? '<span class="etiqueta-tipo completa">Cancelada</span>' : ''}</div>
      </div>
      <div class="orden-cifras"><span>Retener ${etiquetaRegla(r)}</span></div>
      <div class="orden-cifras"><span>Retenido este mes <strong>${moneda(delMes)}</strong>${r.empresas ? ` (${esc(r.empresas)})` : ''}</span></div>
      <div class="barra-avance" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Deuda pagada ${pct}%"><span style="width:${pct}%"></span></div>
      <div class="orden-cifras">
        <span>Deuda <strong>${moneda(r.importe_total)}</strong> · pagado ${moneda(r.descontado_real)}</span>
        ${r.completa ? '' : `<span class="falta">Saldo <strong>${moneda(r.pendiente)}</strong></span>`}
      </div>
      <div class="orden-acciones"><button class="boton chico secundario" type="button" data-detalle="${r.id}">Ver detalle</button>${r.completa ? '' : `<a class="boton chico secundario" href="#/descuentos?retencion=${r.id}">Registrar descuento</a>`}</div>
    </article>`;
}

// Orden con otra regla (BPC, etc.) a la que todavía le falta el importe.
function tarjetaADefinir(r) {
  return `
    <article class="orden ${esc(r.tipo)}">
      <div class="orden-cabecera">
        <div class="orden-persona">${esc(r.colaborador)}
          <span class="sec">CI ${esc(cedula(r.cedula))} · ${esc(r.entidad)}</span>
          ${r.concepto ? `<span class="sec">${esc(r.concepto)}</span>` : ''}
          ${textoBeneficiario(r)}
          ${r.regla && !r.a_definir ? `<span class="sec">Retener ${etiquetaRegla(r)}</span>` : ''}
        </div>
        <div class="orden-etiquetas">${etiquetaTipo(r.tipo)}${r.repite ? '<span class="etiqueta-tipo mensual">Mensual</span>' : ''}${r.arrastre ? `<span class="etiqueta-tipo arrastre">Viene de ${esc(mesCorto(r.periodo))}</span>` : ''}<span class="etiqueta-tipo a-definir">A definir</span></div>
      </div>
      <div class="orden-cifras"><span>Retener ${etiquetaRegla(r)}</span><span class="sec">Importe a definir</span></div>
      <div class="orden-acciones"><button class="boton chico secundario" type="button" data-detalle="${r.id}">Ver detalle</button><button class="boton chico ambar" type="button" ${atributosDefinir(r)}>Definir importe</button></div>
    </article>`;
}

function atributosDefinir(r) {
  return `data-definir="${r.id}" data-regla="${esc(r.regla)}" data-pct="${r.porcentaje ?? ''}" data-base="${r.base || ''}" data-persona="${esc(r.colaborador)}"`;
}

// Pide el importe de una retención "a definir" (si es porcentaje, lo calcula desde el sueldo) y lo guarda.
function conectarDefinirImporte(raiz, alTerminar) {
  raiz.querySelectorAll('[data-definir]').forEach((b) => b.addEventListener('click', () => {
    const pct = b.dataset.pct ? Number(b.dataset.pct) : null;
    const base = b.dataset.base;
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo';
    dlg.innerHTML = `<form method="dialog" class="formulario" novalidate>
      <h2>Definir importe</h2>
      <p>${esc(b.dataset.persona)}<br>Retener ${pct != null ? `<span class="etiqueta-pct ${esc(base)}">${esc(String(pct).replace('.', ','))}% del ${base === 'liquido' ? 'LÍQUIDO' : base === 'nominal' ? 'NOMINAL' : '¿nominal o líquido?'}</span>` : `<strong>${esc(b.dataset.regla)}</strong>`}</p>
      ${pct != null ? `<div class="campo"><label for="dl-sueldo">Sueldo ${base === 'liquido' ? 'líquido' : 'nominal'} del mes</label><input id="dl-sueldo" inputmode="decimal" autocomplete="off" placeholder="Ej.: 45.000"><span class="ayuda">Opcional: si lo ponés, calculo el importe.</span></div>` : ''}
      <div class="campo"><label for="dl-importe">Importe a retener</label><input id="dl-importe" inputmode="decimal" autocomplete="off" placeholder="Ej.: 4.500,50"></div>
      <div class="zona-mensaje"></div>
      <div class="acciones"><button class="boton" value="ok" id="dl-guardar">Guardar</button><button class="boton secundario" value="cancelar" formnovalidate>Cancelar</button></div>
    </form>`;
    document.body.appendChild(dlg);
    const inSueldo = dlg.querySelector('#dl-sueldo');
    const inImp = dlg.querySelector('#dl-importe');
    if (inSueldo) inSueldo.addEventListener('input', () => {
      const v = leerImporte(inSueldo.value);
      inImp.value = v > 0 ? numeroPlano(Math.round((v * pct) / 100)) : '';
    });
    dlg.querySelector('#dl-guardar').addEventListener('click', async (ev) => {
      ev.preventDefault();
      const importe = leerImporte(inImp.value);
      const zona = dlg.querySelector('.zona-mensaje');
      if (!(importe > 0)) { zona.innerHTML = '<div class="mensaje error">Importe no válido. Ej.: 4.500 o 4.500,50</div>'; return; }
      try {
        await api(`/api/retenciones/${b.dataset.definir}/importe`, { metodo: 'POST', cuerpo: { importe_total: importe } });
        dlg.close(); aviso('Importe guardado.'); alTerminar();
      } catch (e) { zona.innerHTML = `<div class="mensaje error">${esc(e.validacion ? e.message : MENSAJE_FALLA)}</div>`; }
    });
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
    (inSueldo || inImp).focus();
  }));
}

// ── Beneficiario (judiciales): nombre, documento y medio de cobro ──

const MEDIOS_COBRO = ['Depósito en cuenta bancaria', 'Mi Dinero', 'Prex', 'Abitab', 'RedPagos', 'Giro', 'Efectivo', 'Otro'];

function camposBeneficiario(p, b = {}) {
  return `
    <div class="campo"><label for="${p}-benef">Nombre y apellido <span class="obligatorio">*</span></label>
      <input id="${p}-benef" maxlength="200" placeholder="A quién se le abona" value="${esc(b.beneficiario === 'A completar' ? '' : b.beneficiario || '')}"></div>
    <div class="fila">
      <div class="campo"><label for="${p}-benef-doc">Documento</label>
        <input id="${p}-benef-doc" maxlength="20" inputmode="numeric" placeholder="Solo números" value="${esc(b.beneficiario_doc || '')}"></div>
      <div class="campo"><label for="${p}-benef-cobro">Medio de cobro</label>
        <select id="${p}-benef-cobro"><option value="">Elegí…</option>${MEDIOS_COBRO.map((m) => `<option ${b.beneficiario_cobro === m ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
    </div>
    <div class="campo"><label for="${p}-benef-cuenta">Cuenta / detalle de cobro</label>
      <input id="${p}-benef-cuenta" maxlength="120" placeholder="Ej.: BROU caja de ahorro 001234567-00001" value="${esc(b.beneficiario_cuenta || '')}"></div>`;
}

function leerBeneficiario(raiz, p) {
  const v = (s) => raiz.querySelector(`#${p}-${s}`).value.trim();
  if (!v('benef')) throw errorLocal('Ingresá el nombre y apellido del beneficiario (obligatorio en las judiciales).');
  return { beneficiario: v('benef'), beneficiario_doc: v('benef-doc'), beneficiario_cobro: v('benef-cobro'), beneficiario_cuenta: v('benef-cuenta') };
}

// "Ana Gómez · Doc. 12345678 · Depósito en cuenta bancaria (BROU …)"
function detalleBeneficiario(r) {
  const partes = [];
  if (r.beneficiario_doc) partes.push(`Doc. ${esc(r.beneficiario_doc)}`);
  if (r.beneficiario_cobro) partes.push(esc(r.beneficiario_cobro) + (r.beneficiario_cuenta ? ` (${esc(r.beneficiario_cuenta)})` : ''));
  else if (r.beneficiario_cuenta) partes.push(esc(r.beneficiario_cuenta));
  return partes.join(' · ');
}

function textoBeneficiario(r) {
  if (!r.beneficiario) return '';
  const falta = r.beneficiario === 'A completar';
  return `<span class="sec">Beneficiario: ${falta ? '<span class="etiqueta-tipo a-definir">A completar</span>' : esc(r.beneficiario)}${detalleBeneficiario(r) ? ` · ${detalleBeneficiario(r)}` : ''}</span>`;
}

function conectarEditarBeneficiario(raiz, filas, alTerminar) {
  raiz.querySelectorAll('[data-benef]').forEach((b) => b.addEventListener('click', () => {
    const r = filas.find((x) => String(x.id) === b.dataset.benef);
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo';
    dlg.innerHTML = `<form method="dialog" class="formulario" novalidate>
      <h2>Datos del beneficiario</h2>
      <p class="nota">${esc(r.colaborador)} · ${esc(r.entidad)}${r.repite ? '<br>Se aplica también a los meses que se repiten.' : ''}</p>
      ${camposBeneficiario('eb', r)}
      <div class="zona-mensaje"></div>
      <div class="acciones"><button class="boton" id="eb-guardar">Guardar</button><button class="boton secundario" value="cancelar" formnovalidate>Cancelar</button></div>
    </form>`;
    document.body.appendChild(dlg);
    dlg.querySelector('#eb-guardar').addEventListener('click', async (ev) => {
      ev.preventDefault();
      const zona = dlg.querySelector('.zona-mensaje');
      try {
        await api(`/api/retenciones/${r.id}/beneficiario`, { metodo: 'POST', cuerpo: leerBeneficiario(dlg, 'eb') });
        dlg.close(); aviso('Beneficiario guardado.'); alTerminar();
      } catch (e) { zona.innerHTML = `<div class="mensaje error">${esc(e.validacion || e.local ? e.message : MENSAJE_FALLA)}</div>`; }
    });
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
    dlg.querySelector('#eb-benef').focus();
  }));
}

// Detalle completo de una retención, con sus descuentos.
function conectarDetalle(raiz, filas, alTerminar) {
  raiz.querySelectorAll('[data-detalle]').forEach((b) => b.addEventListener('click', async () => {
    const r = filas.find((x) => String(x.id) === b.dataset.detalle);
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo ancho';
    dlg.innerHTML = '<p class="cargando">Cargando…</p>';
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
    let descuentos;
    let cambios = { filas: [], total: 0 };
    try {
      [descuentos, cambios] = await Promise.all([
        api(`/api/descuentos?retencion_id=${r.id}`),
        LOCAL && puedeVerPestana('historial') ? api(`/api/historial?retencion_id=${r.id}`).catch(() => ({ filas: [], total: 0 })) : Promise.resolve(cambios),
      ]);
    }
    catch { dlg.innerHTML = `<div class="mensaje error">${MENSAJE_FALLA}</div><div class="acciones"><button class="boton secundario" type="button" data-cerrar>Cerrar</button></div>`; dlg.querySelector('[data-cerrar]').onclick = () => dlg.close(); return; }
    const fila = (t, v) => (v ? `<tr><th>${t}</th><td>${v}</td></tr>` : '');
    const total = r.sin_tope ? `${etiquetaRegla(r)} · sin tope` : r.a_definir ? `A definir · ${etiquetaRegla(r)}` : `${r.tope ? 'Deuda ' : ''}${moneda(r.importe_total)}${r.regla ? ` · ${etiquetaRegla(r)}` : ''}`;
    dlg.innerHTML = `
      <div class="detalle-cabecera"><div><h2>${esc(r.colaborador)}</h2><p class="nota">CI ${esc(cedula(r.cedula))}</p></div>
        <div class="orden-etiquetas">${etiquetaTipo(r.tipo)}${r.repite ? '<span class="etiqueta-tipo mensual">Mensual</span>' : ''}${r.tope ? '<span class="etiqueta-tipo mensual">Hasta cancelar</span>' : r.arrastre ? `<span class="etiqueta-tipo arrastre">Viene de ${esc(mesCorto(r.periodo))}</span>` : ''}${r.completa ? '<span class="etiqueta-tipo completa">Completa</span>' : ''}</div></div>
      <div class="tabla-contenedor"><table class="tabla-detalle"><tbody>
        ${fila('Entidad', esc(r.entidad))}
        ${fila('Período', esc(nombreMes(r.periodo)))}
        ${fila('Retener', total)}
        ${fila('Descontado', moneda(r.descontado_real))}
        ${r.sin_tope || r.a_definir ? '' : fila('Falta descontar', r.completa ? 'Nada: está completa' : `<strong>${moneda(r.pendiente)}</strong>`)}
        ${fila('Concepto', esc(r.concepto))}
        ${fila('Expediente / Juzgado', esc(r.expediente))}
        ${r.tipo === 'judicial' ? fila('Beneficiario', r.beneficiario === 'A completar' ? '<span class="etiqueta-tipo a-definir">A completar</span>' : esc(r.beneficiario)) : ''}
        ${r.tipo === 'judicial' ? fila('Documento', esc(r.beneficiario_doc)) : ''}
        ${r.tipo === 'judicial' ? fila('Medio de cobro', esc(r.beneficiario_cobro)) : ''}
        ${r.tipo === 'judicial' ? fila('Cuenta / detalle', esc(r.beneficiario_cuenta)) : ''}
        ${fila('Se repite', r.repite ? 'Todos los meses' : '')}
        ${fila('Cargada por', `${esc(r.cargado_por)} · ${fecha(r.creado_en)}`)}
        ${r.editado_por ? fila('Última edición', `${esc(r.editado_por)} · ${fecha(r.editado_en)} ${esc(String(r.editado_en || '').slice(11, 16))}`) : ''}
      </tbody></table></div>
      <h3>Descuentos (${descuentos.length})</h3>
      ${descuentos.length ? `<div class="tabla-contenedor"><table>
        <thead><tr><th>Fecha</th><th>Tipo</th><th>Empresa</th><th class="num">Importe</th><th class="num">Saldo luego</th><th>Descontó</th></tr></thead>
        <tbody>${descuentos.map((d) => `<tr><td>${fecha(d.fecha)}</td><td>${esc(d.tipo)}</td><td>${esc(d.empresa)}</td>
          <td class="num">${moneda(d.importe)}</td><td class="num">${d.saldo_despues == null ? '<span class="sec">sin tope</span>' : moneda(d.saldo_despues)}</td><td>${esc(d.descontado_por)}</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="nota">Todavía no tiene descuentos.</p>'}
      ${LOCAL && puedeVerPestana('historial') ? `<h3>Historial de cambios (${cambios.total})</h3>${filasCambios(cambios, 'Todavía no hay cambios anotados de esta retención. Desde ahora queda registrado quién la edita, le descuenta o la borra.')}` : ''}
      <div class="acciones" style="margin-top:16px">
        ${r.completa || r.a_definir ? '' : `<a class="boton" href="#/descuentos?retencion=${r.id}">Registrar descuento</a>`}
        ${r.a_definir ? `<button class="boton ambar" type="button" ${atributosDefinir(r)}>Definir importe</button>` : ''}
        ${r.tipo === 'judicial' ? `<button class="boton secundario" type="button" data-benef="${r.id}">${r.beneficiario === 'A completar' ? 'Completar beneficiario' : 'Editar beneficiario'}</button>` : ''}
        <a class="boton secundario" href="#/reportes?pestana=constancia&colaborador=${r.colaborador_id}">Constancia</a>
        <button class="boton secundario" type="button" data-cerrar>Cerrar</button>
      </div>`;
    dlg.querySelector('[data-cerrar]').addEventListener('click', () => dlg.close());
    dlg.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => dlg.close()));
    const tras = () => { dlg.close(); alTerminar(); };
    conectarDefinirImporte(dlg, tras);
    conectarEditarBeneficiario(dlg, filas, tras);
  }));
}

// ── Retenciones recibidas ──

const filtrosRet = { colaborador_id: '', periodo: null, tipo: '', entidad_id: '', q: '' };

// Buscador de colaboradores: se escribe la cédula o parte del nombre y se elige de la lista.
const sinAcentos = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function conectarBuscadorColaborador(entrada, oculto, lista, colaboradores, { alElegir, sinResultado, alAgregar } = {}) {
  const preparar = (cs) => cs.map((c) => ({ ...c, clave: `${sinAcentos(c.nombre)} ${cedula(c.cedula)}` }));
  let todos = preparar(colaboradores);
  let opciones = [];
  let activa = -1;
  const cerrar = () => { lista.hidden = true; entrada.setAttribute('aria-expanded', 'false'); activa = -1; };
  const elegir = (c) => { oculto.value = c.id; entrada.value = `${c.nombre} · CI ${cedula(c.cedula)}`; cerrar(); if (alElegir) alElegir(c); };
  const marcar = () => lista.querySelectorAll('li[data-i]').forEach((li) => {
    const si = Number(li.dataset.i) === activa;
    li.classList.toggle('activa', si); li.setAttribute('aria-selected', si);
    if (si) li.scrollIntoView({ block: 'nearest' });
  });
  const mostrar = () => {
    const partes = sinAcentos(entrada.value).replace(/[.\-]/g, '').split(/\s+/).filter(Boolean);
    if (!partes.length) { cerrar(); return; }
    const hallados = todos.filter((c) => partes.every((p) => c.clave.includes(p)));
    opciones = hallados.slice(0, 30);
    activa = opciones.length === 1 ? 0 : -1;
    lista.innerHTML = opciones.length
      ? opciones.map((c, i) => `<li role="option" data-i="${i}">${esc(c.nombre)}<span class="sec">CI ${esc(cedula(c.cedula))}</span></li>`).join('')
        + (hallados.length > opciones.length ? `<li class="sin-resultado">Hay ${hallados.length - opciones.length} más: escribí un poco más.</li>` : '')
      : alAgregar
        ? `<li class="sin-resultado">${sinResultado || 'No encontré ningún colaborador con eso.'}</li><li class="agregar-colab" data-agregar role="option">+ Agregarlo como colaborador nuevo</li>`
        : `<li class="sin-resultado">${sinResultado || 'No encontré ningún colaborador con eso. Si es nuevo, cargalo en <a href="#/colaboradores">Colaboradores</a>.'}</li>`;
    lista.hidden = false; entrada.setAttribute('aria-expanded', 'true'); marcar();
  };
  entrada.addEventListener('input', () => { const habia = oculto.value; oculto.value = ''; mostrar(); if (habia && alElegir) alElegir(null); });
  entrada.addEventListener('focus', () => { if (!oculto.value && entrada.value) mostrar(); });
  entrada.addEventListener('keydown', (ev) => {
    if (lista.hidden) { if (ev.key === 'ArrowDown') mostrar(); return; }
    if (ev.key === 'ArrowDown') { ev.preventDefault(); activa = Math.min(activa + 1, opciones.length - 1); marcar(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); activa = Math.max(activa - 1, 0); marcar(); }
    else if (ev.key === 'Enter') {
      if (opciones[activa]) { ev.preventDefault(); elegir(opciones[activa]); }
      else if (alAgregar && !opciones.length) { ev.preventDefault(); const t = entrada.value; cerrar(); alAgregar(t); }
    }
    else if (ev.key === 'Escape') cerrar();
  });
  // mousedown para que elija antes de que el campo pierda el foco
  lista.addEventListener('mousedown', (ev) => {
    const li = ev.target.closest('li[data-i]');
    if (li) { ev.preventDefault(); elegir(opciones[Number(li.dataset.i)]); return; }
    if (alAgregar && ev.target.closest('li[data-agregar]')) { ev.preventDefault(); const t = entrada.value; cerrar(); alAgregar(t); }
  });
  // Si el campo vuelve a tener el foco antes de que se cierre la lista (por ejemplo al volver de una ventana), no se cierra.
  let cierrePendiente = null;
  entrada.addEventListener('blur', () => { cierrePendiente = setTimeout(cerrar, 150); });
  ['focus', 'input'].forEach((t) => entrada.addEventListener(t, () => clearTimeout(cierrePendiente)));
  return {
    limpiar: () => { oculto.value = ''; entrada.value = ''; cerrar(); },
    elegirId: (id) => { const c = todos.find((x) => String(x.id) === String(id)); if (c) elegir(c); },
    cambiarLista: (cs) => { todos = preparar(cs); },
  };
}

// Alta rápida de un colaborador desde otra pantalla. Lo escrito en el buscador se usa para llenar la cédula o el nombre.
// Devuelve el colaborador creado ({id, cedula, nombre}) o null si se cancela.
function dialogoNuevoColaborador(escrito = '') {
  const t = String(escrito || '').trim();
  const soloNumeros = /^[\d.\-\s]+$/.test(t);
  return new Promise((resolver) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo';
    dlg.innerHTML = `<form id="nc-form" novalidate>
      <h2>Nuevo colaborador</h2>
      <div class="campo"><label for="nc-ci">Cédula <span class="obligatorio">*</span></label>
        <input id="nc-ci" inputmode="numeric" maxlength="12" placeholder="12345672" value="${esc(soloNumeros ? t.replace(/\D/g, '') : '')}">
        <span class="ayuda">Solo números, con el dígito verificador al final.</span></div>
      <div class="campo"><label for="nc-nombre">Nombre completo <span class="obligatorio">*</span></label>
        <input id="nc-nombre" maxlength="200" value="${esc(soloNumeros ? '' : t)}"></div>
      <p class="mensaje error" id="nc-error" role="alert" hidden></p>
      <div class="acciones"><button class="boton" type="submit" id="nc-guardar">Guardar y elegir</button><button class="boton secundario" type="button" id="nc-cancelar">Cancelar</button></div>
    </form>`;
    document.body.appendChild(dlg);
    let creado = null;
    const form = dlg.querySelector('#nc-form');
    const error = dlg.querySelector('#nc-error');
    dlg.querySelector('#nc-cancelar').addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => { resolver(creado); dlg.remove(); });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      error.hidden = true;
      const datos = { cedula: form.querySelector('#nc-ci').value.trim(), nombre: form.querySelector('#nc-nombre').value.trim() };
      if (!datos.cedula || !datos.nombre) { error.textContent = 'Completá la cédula y el nombre.'; error.hidden = false; return; }
      const boton = form.querySelector('#nc-guardar');
      boton.disabled = true;
      try {
        const res = await api('/api/colaboradores', { metodo: 'POST', cuerpo: datos });
        creado = { id: res.id, cedula: datos.cedula.replace(/\D/g, ''), nombre: datos.nombre };
        dlg.close();
      } catch (err) {
        error.textContent = err.validacion ? err.message : MENSAJE_FALLA; error.hidden = false; boton.disabled = false;
      }
    });
    dlg.showModal();
    form.querySelector(soloNumeros && t ? '#nc-nombre' : '#nc-ci').focus();
  });
}

// ── Importar la planilla mensual de cooperativas y ANDA (Excel .xlsx) ──
// Lee el .xlsx en el navegador (es un .zip con XML adentro), sin librerías.
async function leerXlsx(buffer) {
  const dv = new DataView(buffer);
  let fin = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { fin = i; break; }
  if (fin < 0) throw new Error('no-xlsx');
  const archivos = new Map();
  let p = dv.getUint32(fin + 16, true);
  const total = dv.getUint16(fin + 10, true);
  const dec = new TextDecoder();
  for (let k = 0; k < total; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('no-xlsx');
    const metodo = dv.getUint16(p + 10, true);
    const tam = dv.getUint32(p + 20, true);
    const ln = dv.getUint16(p + 28, true), le = dv.getUint16(p + 30, true), lc = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const nombre = dec.decode(new Uint8Array(buffer, p + 46, ln));
    archivos.set(nombre, { metodo, tam, local });
    p += 46 + ln + le + lc;
  }
  async function leer(nombre) {
    const a = archivos.get(nombre);
    if (!a) return null;
    const ini = a.local + 30 + dv.getUint16(a.local + 26, true) + dv.getUint16(a.local + 28, true);
    const datos = new Uint8Array(buffer, ini, a.tam);
    if (a.metodo === 0) return dec.decode(datos);
    if (a.metodo !== 8) throw new Error('no-xlsx');
    const flujo = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(flujo).text();
  }
  const xml = async (n) => { const t = await leer(n); return t == null ? null : new DOMParser().parseFromString(t, 'application/xml'); };
  const hijos = (nodo, tag) => [...nodo.getElementsByTagName('*')].filter((x) => x.localName === tag);
  const wb = await xml('xl/workbook.xml');
  if (!wb) throw new Error('no-xlsx');
  const rels = await xml('xl/_rels/workbook.xml.rels');
  const destinos = new Map(rels ? hijos(rels, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]) : []);
  const ss = await xml('xl/sharedStrings.xml');
  const textos = ss ? hijos(ss, 'si').map((si) => hijos(si, 't').map((t) => t.textContent).join('')) : [];
  const hojas = [];
  for (const h of hijos(wb, 'sheet')) {
    const rid = [...h.attributes].find((a) => a.localName === 'id' && a.prefix)?.value;
    let destino = destinos.get(rid) || '';
    destino = destino.startsWith('/') ? destino.slice(1) : `xl/${destino.replace(/^\.\//, '')}`;
    hojas.push({ nombre: h.getAttribute('name'), cargar: async () => {
      const doc = await xml(destino);
      const filas = [];
      if (!doc) return filas;
      for (const row of hijos(doc, 'row')) {
        const nro = Number(row.getAttribute('r'));
        const celdas = [];
        for (const c of hijos(row, 'c')) {
          const ref = c.getAttribute('r') || '';
          const letras = ref.replace(/\d+/g, '');
          const col = [...letras].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
          const t = c.getAttribute('t');
          const v = hijos(c, 'v')[0]?.textContent;
          let valor = null;
          if (t === 's') valor = textos[Number(v)] ?? null;
          else if (t === 'inlineStr') valor = hijos(c, 't').map((x) => x.textContent).join('');
          else if (t === 'str' || t === 'e') valor = v ?? null;
          else if (t === 'b') valor = v === '1';
          else if (v != null && v !== '') valor = Number(v);
          if (valor !== null && valor !== '' && col >= 0) celdas[col] = valor;
        }
        filas.push({ nro, celdas });
      }
      return filas;
    } });
  }
  return hojas;
}

// Columnas de cooperativas y ANDA que trae la planilla (además, cualquier entidad comercial ya cargada con ese nombre).
const COLUMNAS_PLANILLA = ['COPAC', 'COMAG', 'HORIZONTE', 'VERDE', 'CINTEPA', 'COPOL', 'ACAC', 'ANDA'];
const MESES_TXT = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const sinTilde = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

// De las filas de una hoja saca un valor por persona y entidad.
function valoresPlanilla(filas, entidades) {
  const comerciales = entidades.filter((e) => e.tipo !== 'judicial').map((e) => sinTilde(e.nombre));
  const enc = filas.find((f) => f.celdas.some((c) => sinTilde(c) === 'nombre') && f.celdas.some((c) => /^(cedula|ci|c\.i\.?)$/.test(sinTilde(c))));
  if (!enc) return { error: 'No encontré la fila de títulos con "Nombre" y "Cédula".' };
  const iNom = enc.celdas.findIndex((c) => sinTilde(c) === 'nombre');
  const iCi = enc.celdas.findIndex((c) => /^(cedula|ci|c\.i\.?)$/.test(sinTilde(c)));
  const columnas = [];
  enc.celdas.forEach((c, i) => {
    const t = sinTilde(c);
    if (!t || i === iNom || i === iCi) return;
    if (COLUMNAS_PLANILLA.some((n) => sinTilde(n) === t) || comerciales.includes(t)) columnas.push({ i, entidad: String(c).trim() });
  });
  if (!columnas.length) return { error: 'No encontré columnas de cooperativas ni de ANDA (COPAC, COMAG, HORIZONTE, VERDE, CINTEPA, COPOL, ACAC, ANDA).' };
  const valores = [];
  for (const f of filas.filter((x) => x.nro > enc.nro)) {
    for (const c of columnas) {
      const v = f.celdas[c.i];
      if (v == null || (typeof v === 'string' && !v.trim()) || v === 0) continue;
      valores.push({ fila: f.nro, nombre: String(f.celdas[iNom] ?? '').trim(), cedula: String(f.celdas[iCi] ?? '').trim(), entidad: c.entidad, valor: typeof v === 'number' ? Math.round(v * 100) / 100 : String(v) });
    }
  }
  return { columnas: columnas.map((c) => c.entidad), valores };
}

function conectarImportarPlanilla(boton, cat, alTerminar) {
  boton.addEventListener('click', () => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo ancho';
    dlg.innerHTML = `<form method="dialog" class="formulario" novalidate>
      <h2>Importar planilla de cooperativas y ANDA</h2>
      <p>Subí el Excel del mes (por ejemplo <em>Retenciones para quincenas.xlsx</em>). Se cargan solo las columnas de cooperativas y ANDA${empresaSistemaActual.nombre ? `, en <strong>${esc(empresaSistemaActual.nombre)}</strong>` : ''}. Antes de guardar te muestro qué va a entrar.</p>
      <div class="campo"><label for="ip-archivo">Planilla de Excel (.xlsx)</label><input type="file" id="ip-archivo" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div>
      <p class="nota" style="margin:-4px 0 12px">¿No sabés qué formato usar? <button class="enlace" type="button" id="ip-ejemplo">Descargar un Excel de ejemplo</button></p>
      <div class="fila" id="ip-opciones" hidden>
        <div class="campo"><label for="ip-hoja">Hoja</label><select id="ip-hoja"></select></div>
        <div class="campo"><label for="ip-mes">Cargar en el mes</label><input type="month" id="ip-mes" value="${esc(cat.mes_trabajo || mesActual())}"></div>
      </div>
      <div id="ip-zona"></div>
      <div class="acciones"><button class="boton" type="button" id="ip-guardar" hidden>Importar</button><button class="boton secundario" value="cancelar" formnovalidate>Cerrar</button></div>
    </form>`;
    document.body.appendChild(dlg);
    const zona = dlg.querySelector('#ip-zona');
    const selHoja = dlg.querySelector('#ip-hoja');
    const inMes = dlg.querySelector('#ip-mes');
    const btn = dlg.querySelector('#ip-guardar');
    let hojas = [];
    let enviar = null;
    const msj = (clase, html) => { zona.innerHTML = `<div class="mensaje ${clase}" style="margin-top:12px">${html}</div>`; };
    const hojaDelMes = () => {
      const nombre = MESES_TXT[Number(inMes.value.slice(5, 7)) - 1];
      const i = hojas.findIndex((h) => { const t = sinTilde(h.nombre).replace('setiembre', 'septiembre'); return t === nombre || t.startsWith(nombre + ' '); });
      return i;
    };
    async function previa() {
      btn.hidden = true; enviar = null;
      const hoja = hojas[Number(selHoja.value)];
      if (!hoja) return;
      zona.innerHTML = '<p class="cargando">Leyendo la planilla…</p>';
      let r;
      try { r = valoresPlanilla(await hoja.cargar(), cat.entidades); } catch { msj('error', 'No pude leer esa hoja.'); return; }
      if (r.error) { msj('error', `${esc(r.error)} Revisá que sea la hoja correcta.`); return; }
      if (!r.valores.length) { msj('error', `La hoja <strong>${esc(hoja.nombre)}</strong> no tiene valores en ${esc(r.columnas.join(', '))}.`); return; }
      const cuerpo = { periodo: inMes.value, filas: r.valores };
      let res;
      try { res = await api('/api/importar-planilla', { metodo: 'POST', cuerpo: { ...cuerpo, aplicar: false } }); }
      catch (e) { msj('error', esc(e.validacion ? e.message : MENSAJE_FALLA)); return; }
      const est = { nueva: ['completa', 'Nueva'], igual: ['pendiente', 'Ya estaba'], cambia: ['a-definir', 'Cambia'], error: ['arrastre', 'No se carga'] };
      const orden = { error: 0, cambia: 1, nueva: 2, igual: 3 };
      const filas = [...res.filas].sort((a, b) => orden[a.estado] - orden[b.estado] || a.fila - b.fila);
      zona.innerHTML = `
        <div class="mensaje ${res.nuevas || res.cambian ? 'ok' : 'editando'}" style="margin-top:12px">
          Hoja <strong>${esc(hoja.nombre)}</strong> → <strong>${esc(nombreMes(res.periodo))}</strong>: ${res.filas.length} valores (${esc(r.columnas.join(', '))}).<br>
          <strong>${res.nuevas}</strong> ${res.nuevas === 1 ? 'nueva' : 'nuevas'} · <strong>${res.iguales}</strong> ya ${res.iguales === 1 ? 'estaba' : 'estaban'} igual${res.cambian ? ` · <strong>${res.cambian}</strong> ${res.cambian === 1 ? 'cambia' : 'cambian'} de importe` : ''}${res.errores ? ` · <strong>${res.errores}</strong> no se ${res.errores === 1 ? 'puede' : 'pueden'} cargar` : ''}${res.colaboradores ? ` · ${res.colaboradores} ${res.colaboradores === 1 ? 'colaborador nuevo' : 'colaboradores nuevos'}` : ''}${res.entidades.length ? ` · entidades nuevas: ${esc([...new Set(res.entidades)].join(', '))}` : ''}
        </div>
        <div class="tabla-contenedor" style="margin-top:10px;max-height:46vh;overflow:auto"><table>
          <thead><tr><th>Fila</th><th>Colaborador</th><th>Entidad</th><th class="num">Valor</th><th>Qué pasa</th></tr></thead>
          <tbody>${filas.map((f) => `<tr><td>${f.fila}</td><td>${esc(f.nombre)}<span class="sec"> · CI ${esc(f.cedula)}</span>${f.colaboradorNuevo ? ' <span class="etiqueta-tipo mensual">nuevo</span>' : ''}</td><td>${esc(f.entidad)}</td><td class="num">${esc(f.valor)}</td>
            <td><span class="etiqueta-tipo ${est[f.estado][0]}">${est[f.estado][1]}</span>${f.estado === 'cambia' ? `<span class="sec"> antes ${esc(f.antes)}</span>` : ''}${f.error ? `<span class="sec"> ${esc(f.error)}</span>` : ''}</td></tr>`).join('')}</tbody>
        </table></div>
        ${res.sobran.length ? `<h3>Están en el sistema y no en la planilla (${res.sobran.length})</h3><p class="sec">No se borran: si no corresponden, eliminalas a mano.</p>
          <ul>${res.sobran.map((x) => `<li>${esc(x.nombre)} · ${esc(x.entidad)} · ${esc(x.valor)}</li>`).join('')}</ul>` : ''}`;
      if (res.nuevas || res.cambian) {
        btn.hidden = false;
        btn.textContent = `Importar ${res.nuevas + res.cambian} ${res.nuevas + res.cambian === 1 ? 'retención' : 'retenciones'}`;
        enviar = cuerpo;
      }
    }
    dlg.querySelector('#ip-archivo').addEventListener('change', async (ev) => {
      const archivo = ev.target.files[0];
      dlg.querySelector('#ip-opciones').hidden = true; btn.hidden = true; zona.innerHTML = '';
      if (!archivo) return;
      if (/\.xls$/i.test(archivo.name)) { msj('error', 'Ese archivo es de Excel viejo (.xls). Abrilo en Excel y guardalo como <strong>Libro de Excel (.xlsx)</strong>.'); return; }
      try { hojas = await leerXlsx(await archivo.arrayBuffer()); } catch { msj('error', 'No pude abrir el archivo. Tiene que ser un Excel .xlsx.'); return; }
      if (!hojas.length) { msj('error', 'El Excel no tiene hojas.'); return; }
      selHoja.innerHTML = hojas.map((h, i) => `<option value="${i}">${esc(h.nombre)}</option>`).join('');
      const i = hojaDelMes();
      selHoja.value = String(i >= 0 ? i : hojas.length - 1);
      dlg.querySelector('#ip-opciones').hidden = false;
      previa();
    });
    dlg.querySelector('#ip-ejemplo').addEventListener('click', async () => {
      const mes = inMes.value || cat.mes_trabajo || mesActual();
      try { await descargarArchivo(`/api/importar-planilla/ejemplo?${new URLSearchParams({ mes })}`, `Ejemplo planilla cooperativas y ANDA ${mes}.xlsx`); }
      catch (e) { msj('error', esc(e.validacion ? e.message : MENSAJE_FALLA)); }
    });
    selHoja.addEventListener('change', previa);
    inMes.addEventListener('change', () => { const i = hojaDelMes(); if (i >= 0) selHoja.value = String(i); previa(); });
    btn.addEventListener('click', async () => {
      if (!enviar) return;
      btn.disabled = true;
      try {
        const res = await api('/api/importar-planilla', { metodo: 'POST', cuerpo: { ...enviar, aplicar: true } });
        dlg.close();
        aviso(`Listo: ${res.nuevas} ${res.nuevas === 1 ? 'retención nueva' : 'retenciones nuevas'}${res.cambian ? ` y ${res.cambian} con el importe actualizado` : ''} en ${nombreMes(res.periodo).toLowerCase()}.`);
        alTerminar();
      } catch (e) { btn.disabled = false; msj('error', esc(e.validacion ? e.message : MENSAJE_FALLA)); }
    });
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
  });
}

// ── Importar descuentos desde Excel (por ejemplo, lo que faltó cargar según el control de recibos) ──
// Columnas (fila de títulos): Cédula, Nombre, Entidad, Retención, Tipo, Importe, Empresa y, opcional, "Dice hoy el sistema".
function valoresDescuentos(filas) {
  const t = (c) => sinTilde(c).replace(/[.:]/g, '');
  const enc = filas.find((f) => f.celdas.some((c) => /^(cedula|ci)$/.test(t(c))) && f.celdas.some((c) => t(c) === 'importe'));
  if (!enc) return { error: 'No encontré la fila de títulos con "Cédula" e "Importe".' };
  const col = (re) => enc.celdas.findIndex((c) => re.test(t(c)));
  const i = {
    cedula: col(/^(cedula|ci)$/), nombre: col(/^(nombre|colaborador|persona)$/), entidad: col(/^(entidad|tipo de retencion)$/),
    retencion: col(/^retencion/), tipo: col(/^(tipo|quincena|quincena \/ tipo)$/), importe: col(/^importe$/),
    empresa: col(/^(empresa|cliente)/), corrige: col(/^dice hoy/),
  };
  if (i.entidad < 0 || i.tipo < 0 || i.empresa < 0) return { error: 'Faltan columnas: tiene que tener Entidad, Tipo y Empresa.' };
  const val = (f, k) => (i[k] >= 0 ? f.celdas[i[k]] ?? '' : '');
  const valores = filas.filter((f) => f.nro > enc.nro && f.celdas[i.cedula] != null && String(f.celdas[i.cedula]).trim() !== '' && val(f, 'importe') !== '')
    .map((f) => ({ fila: f.nro, cedula: String(val(f, 'cedula')).trim(), nombre: String(val(f, 'nombre')).trim(), entidad: String(val(f, 'entidad')).trim(), retencion: String(val(f, 'retencion')).trim(), tipo: String(val(f, 'tipo')).trim(), importe: val(f, 'importe'), empresa: String(val(f, 'empresa')).trim(), corrige: val(f, 'corrige') }));
  return { valores };
}

function conectarImportarDescuentos(boton, cat, alTerminar) {
  boton.addEventListener('click', () => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialogo ancho';
    dlg.innerHTML = `<form method="dialog" class="formulario" novalidate>
      <h2>Importar descuentos de Excel</h2>
      <p>Subí un Excel con una fila por descuento: <strong>Cédula, Nombre, Entidad, Retención, Tipo, Importe y Empresa</strong>${empresaSistemaActual.nombre ? `. Se cargan en <strong>${esc(empresaSistemaActual.nombre)}</strong>` : ''}. Antes de guardar te muestro qué va a entrar. Si un descuento ya está cargado, no se repite.</p>
      <div class="campo"><label for="idc-archivo">Archivo de Excel (.xlsx)</label><input type="file" id="idc-archivo" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></div>
      <div class="fila" id="idc-opciones" hidden>
        <div class="campo"><label for="idc-hoja">Hoja</label><select id="idc-hoja"></select></div>
        <div class="campo"><label for="idc-mes">Retenciones del mes</label><input type="month" id="idc-mes" value="${esc(cat.mes_trabajo || mesActual())}"></div>
      </div>
      <div id="idc-zona"></div>
      <div class="acciones"><button class="boton" type="button" id="idc-guardar" hidden>Importar</button><button class="boton secundario" value="cancelar" formnovalidate>Cerrar</button></div>
    </form>`;
    document.body.appendChild(dlg);
    const zona = dlg.querySelector('#idc-zona');
    const selHoja = dlg.querySelector('#idc-hoja');
    const inMes = dlg.querySelector('#idc-mes');
    const btn = dlg.querySelector('#idc-guardar');
    let hojas = [];
    let enviar = null;
    const msj = (clase, html) => { zona.innerHTML = `<div class="mensaje ${clase}" style="margin-top:12px">${html}</div>`; };
    async function previa() {
      btn.hidden = true; enviar = null;
      const hoja = hojas[Number(selHoja.value)];
      if (!hoja) return;
      zona.innerHTML = '<p class="cargando">Leyendo el archivo…</p>';
      let r;
      try { r = valoresDescuentos(await hoja.cargar()); } catch { msj('error', 'No pude leer esa hoja.'); return; }
      if (r.error) { msj('error', `${esc(r.error)} Revisá que sea la hoja correcta.`); return; }
      if (!r.valores.length) { msj('error', `La hoja <strong>${esc(hoja.nombre)}</strong> no tiene descuentos.`); return; }
      const cuerpo = { periodo: inMes.value, filas: r.valores, descontado_por: recordar.leer('quien') || usuarioSesion(), fecha: hoy() };
      let res;
      try { res = await api('/api/importar-descuentos', { metodo: 'POST', cuerpo: { ...cuerpo, aplicar: false } }); }
      catch (e) { msj('error', esc(e.validacion ? e.message : MENSAJE_FALLA)); return; }
      const est = { nuevo: ['completa', 'Nuevo'], corrige: ['a-definir', 'Corrige'], igual: ['pendiente', 'Ya estaba'], error: ['arrastre', 'No se carga'] };
      const orden = { error: 0, corrige: 1, nuevo: 2, igual: 3 };
      const filas = [...res.filas].sort((a, b) => orden[a.estado] - orden[b.estado] || a.fila - b.fila);
      const pesos = (c) => (c == null ? '' : moneda(c));
      zona.innerHTML = `
        <div class="mensaje ${res.nuevos || res.corrigen ? 'ok' : 'editando'}" style="margin-top:12px">
          Hoja <strong>${esc(hoja.nombre)}</strong> → retenciones de <strong>${esc(nombreMes(res.periodo))}</strong>: ${res.filas.length} ${res.filas.length === 1 ? 'fila' : 'filas'}.<br>
          <strong>${res.nuevos}</strong> ${res.nuevos === 1 ? 'descuento nuevo' : 'descuentos nuevos'}${res.corrigen ? ` · <strong>${res.corrigen}</strong> ${res.corrigen === 1 ? 'corrige' : 'corrigen'} el importe` : ''} · <strong>${res.iguales}</strong> ya ${res.iguales === 1 ? 'estaba' : 'estaban'}${res.errores ? ` · <strong>${res.errores}</strong> no se ${res.errores === 1 ? 'puede' : 'pueden'} cargar` : ''}${res.retencionesNuevas ? ` · ${res.retencionesNuevas} ${res.retencionesNuevas === 1 ? 'retención nueva' : 'retenciones nuevas'}` : ''}
        </div>
        <div class="tabla-contenedor" style="margin-top:10px;max-height:46vh;overflow:auto"><table>
          <thead><tr><th>Fila</th><th>Colaborador</th><th>Retención</th><th>Tipo</th><th class="num">Importe</th><th>Empresa</th><th>Qué pasa</th></tr></thead>
          <tbody>${filas.map((f) => `<tr><td>${f.fila}</td><td>${esc(f.nombre)}<span class="sec"> · CI ${esc(f.cedula)}</span></td>
            <td>${esc(f.entidad)}${f.retencion ? `<span class="sec"> · ${esc(f.retencion)}</span>` : ''}${f.retencionNueva ? ' <span class="etiqueta-tipo mensual">retención nueva</span>' : ''}</td>
            <td>${esc(f.tipo)}</td><td class="num">${esc(pesos(f.importe))}</td><td>${esc(f.empresa)}</td>
            <td><span class="etiqueta-tipo ${est[f.estado][0]}">${est[f.estado][1]}</span>${f.estado === 'corrige' ? `<span class="sec"> antes ${esc(pesos(f.corrige))}</span>` : ''}${f.error ? `<span class="sec"> ${esc(f.error)}</span>` : ''}</td></tr>`).join('')}</tbody>
        </table></div>`;
      if (res.nuevos || res.corrigen) {
        btn.hidden = false;
        const n = res.nuevos + res.corrigen;
        btn.textContent = `Importar ${n} ${n === 1 ? 'descuento' : 'descuentos'}`;
        enviar = cuerpo;
      }
    }
    dlg.querySelector('#idc-archivo').addEventListener('change', async (ev) => {
      const archivo = ev.target.files[0];
      dlg.querySelector('#idc-opciones').hidden = true; btn.hidden = true; zona.innerHTML = '';
      if (!archivo) return;
      if (/\.xls$/i.test(archivo.name)) { msj('error', 'Ese archivo es de Excel viejo (.xls). Abrilo en Excel y guardalo como <strong>Libro de Excel (.xlsx)</strong>.'); return; }
      try { hojas = await leerXlsx(await archivo.arrayBuffer()); } catch { msj('error', 'No pude abrir el archivo. Tiene que ser un Excel .xlsx.'); return; }
      if (!hojas.length) { msj('error', 'El Excel no tiene hojas.'); return; }
      selHoja.innerHTML = hojas.map((h, i) => `<option value="${i}">${esc(h.nombre)}</option>`).join('');
      dlg.querySelector('#idc-opciones').hidden = false;
      previa();
    });
    selHoja.addEventListener('change', previa);
    inMes.addEventListener('change', previa);
    btn.addEventListener('click', async () => {
      if (!enviar) return;
      btn.disabled = true;
      try {
        const res = await api('/api/importar-descuentos', { metodo: 'POST', cuerpo: { ...enviar, aplicar: true } });
        dlg.close();
        aviso(`Listo: ${res.nuevos} ${res.nuevos === 1 ? 'descuento nuevo' : 'descuentos nuevos'}${res.corrigen ? ` y ${res.corrigen} ${res.corrigen === 1 ? 'corregido' : 'corregidos'}` : ''}${res.retencionesNuevas ? ` (${res.retencionesNuevas} ${res.retencionesNuevas === 1 ? 'retención nueva' : 'retenciones nuevas'})` : ''}.`);
        alTerminar();
      } catch (e) { btn.disabled = false; msj('error', esc(e.validacion ? e.message : MENSAJE_FALLA)); }
    });
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
  });
}

async function vistaRetenciones(_params, vigente) {
  const cat = await api('/api/catalogos');
  if (!vigente()) return;
  // Arranca mostrando solo el mes de trabajo: los meses cerrados no aparecen salvo que se elija ese período.
  if (filtrosRet.periodo === null) filtrosRet.periodo = cat.mes_trabajo;
  $app.innerHTML = `
    <div class="encabezado"><div><h1>Retenciones recibidas</h1><p>Órdenes judiciales y comerciales que llegan para descontar a los colaboradores.</p></div>
      ${LOCAL && tienePerfil('admin', 'retenciones') ? '<button class="boton secundario" type="button" id="importar-planilla">Importar planilla de Excel</button>' : ''}</div>
    <div class="apilado">
      <section class="tarjeta" id="tarjeta-form-ret">
        <h2 id="titulo-form-ret">Cargar retención</h2>
        <div class="mensaje editando" id="aviso-edicion" hidden></div>
        ${!cat.colaboradores.length || !cat.entidades.length
          ? `<p class="mensaje error">Primero cargá ${!cat.colaboradores.length ? '<a href="#/colaboradores">colaboradores</a>' : ''}${!cat.colaboradores.length && !cat.entidades.length ? ' y ' : ''}${!cat.entidades.length ? '<a href="#/entidades">entidades</a>' : ''}.</p>` : ''}
        <form class="formulario form-ancho" id="form-ret" novalidate>
          <div class="campo buscador"><label for="r-colab-q">Colaborador <span class="obligatorio">*</span></label>
            <input id="r-colab-q" autocomplete="off" spellcheck="false" placeholder="Escribí la cédula o el nombre" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="r-colab-lista">
            <input type="hidden" id="r-colab">
            <ul class="sugerencias" id="r-colab-lista" role="listbox" hidden></ul>
            <button type="button" class="enlace-boton" id="r-colab-nuevo">+ Agregar colaborador nuevo</button></div>
          <div class="campo"><label for="r-ent">Entidad acreedora <span class="obligatorio">*</span></label>
            <select id="r-ent" required><option value="">Elegí…</option>
              ${cat.entidades.map((e) => `<option value="${e.id}" data-tipo="${e.tipo}" data-pasa="${e.pasa_saldo ? 1 : 0}">${esc(e.nombre)}${normalizarTxt(e.nombre) === normalizarTxt(tipoTxt[e.tipo]) ? '' : ` (${tipoTxt[e.tipo]})`}</option>`).join('')}
            </select></div>
          <div class="fila">
            <div class="campo"><label for="r-periodo">Período <span class="obligatorio">*</span></label>
              <input type="month" id="r-periodo" value="${esc(cat.mes_trabajo || mesActual())}" max="${esc(cat.mes_trabajo || '')}" required>
              <span class="ayuda">Se está trabajando ${esc(nombreMes(cat.mes_trabajo || mesActual()).toLowerCase())}. El mes siguiente se habilita al cerrarlo en el Panel.</span></div>
            <div class="campo"><label for="r-calculo">Cómo se calcula <span class="obligatorio">*</span></label>
              <select id="r-calculo"><option value="fijo">Importe fijo</option><option value="porcentaje">Porcentaje del sueldo</option><option value="otra">Otra regla (BPC, etc.)</option></select></div>
          </div>
          <div class="fila" id="campos-pct" hidden>
            <div class="campo"><label for="r-pct">Porcentaje a retener <span class="obligatorio">*</span></label>
              <input id="r-pct" inputmode="decimal" placeholder="20" autocomplete="off"></div>
            <div class="campo"><label for="r-base">Sobre el sueldo <span class="obligatorio">*</span></label>
              <select id="r-base"><option value="">Elegí…</option><option value="Nominal">Nominal</option><option value="Líquido">Líquido</option></select></div>
          </div>
          <div class="campo" id="campo-tope" hidden><label class="check"><input type="checkbox" id="r-tope"> Tiene un saldo total a descontar (deuda)</label>
            <span class="ayuda">Cada mes se retiene como máximo ese porcentaje, hasta terminar de descontar el saldo. Cuando llega a 0, la retención se cancela sola.</span></div>
          <div class="campo" id="campo-regla" hidden><label for="r-regla">Regla <span class="obligatorio">*</span></label>
            <input id="r-regla" maxlength="60" placeholder="Ej.: 1,5 BPC"></div>
          <div class="campo"><label for="r-importe"><span id="importe-titulo">Importe total</span> <span class="obligatorio" id="importe-obligatorio">*</span></label>
            <input id="r-importe" inputmode="decimal" placeholder="2.000,00" autocomplete="off">
            <span class="ayuda" id="importe-ayuda" hidden>Si todavía no sabés el importe, dejalo vacío: la retención queda “a definir”.</span></div>
          <p class="nota" id="nota-mes" hidden></p>
          <div class="fila" id="fila-mensual" hidden>
            <div class="campo"><label class="check"><input type="checkbox" id="r-mensual"> Se repite todos los meses</label>
              <span class="ayuda">Se crea sola cada mes hasta que le des de baja. Si es por porcentaje, se crea cada mes con el mismo porcentaje.</span></div>
            <div class="campo" id="campo-hasta" hidden><label for="r-hasta">Hasta (opcional)</label><input type="month" id="r-hasta"></div>
          </div>
          <div class="campo"><label for="r-concepto">Concepto</label><input id="r-concepto" maxlength="200" placeholder="Ej.: Pensión alimenticia, cuota crédito"></div>
          <div class="campo"><label for="r-exp">N° de expediente / Juzgado</label><input id="r-exp" maxlength="200"></div>
          <fieldset class="grupo-benef" id="campo-benef" hidden>
            <legend>Beneficiario</legend>
            ${camposBeneficiario('r')}
          </fieldset>
          <div class="campo" id="campo-cargo"><label for="r-cargo">Cargada por <span class="obligatorio">*</span></label>
            <input id="r-cargo" maxlength="80" value="${esc(recordar.leer('cargo') || usuarioSesion())}" required></div>
          <div class="zona-mensaje"></div>
          <div class="acciones"><button class="boton" type="submit" id="r-guardar">Guardar retención</button>
            <button class="boton secundario" type="button" id="r-cancelar-edicion" hidden>Cancelar</button></div>
        </form>
      </section>

      <section class="tarjeta">
        <h2>Listado</h2>
        <div class="filtros">
          <div class="campo buscador"><label for="f-colab-q">Persona</label>
            <input id="f-colab-q" type="search" autocomplete="off" spellcheck="false" placeholder="Cédula o nombre" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="f-colab-lista">
            <input type="hidden" id="f-colab"><ul class="sugerencias" id="f-colab-lista" role="listbox" hidden></ul></div>
          <div class="campo"><label for="f-periodo">Período</label><input type="month" id="f-periodo" value="${esc(filtrosRet.periodo)}"></div>
          <div class="campo"><label for="f-tipo">Tipo de retención</label><select id="f-tipo">
            <option value="">Todas</option><option value="judicial">Judicial</option><option value="comercial">Comercial</option><option value="otros">Otros descuentos</option></select></div>
          <div class="campo"><label for="f-entidad">Entidad</label><select id="f-entidad"><option value="">Todas</option>${cat.entidades.map((e) => `<option value="${e.id}" data-tipo="${esc(e.tipo)}">${esc(e.nombre)}</option>`).join('')}</select></div>
          <div class="campo ancho"><label for="f-q">Buscar</label><input id="f-q" type="search" placeholder="Nombre, CI, entidad, concepto, beneficiario" value="${esc(filtrosRet.q)}"></div>
        </div>
        <div id="lista-ret"><p class="cargando">Cargando…</p></div>
      </section>
    </div>`;

  document.getElementById('f-tipo').value = filtrosRet.tipo;
  document.getElementById('f-entidad').value = filtrosRet.entidad_id;
  // La lista de entidades muestra solo las del tipo elegido.
  const selFTipo = document.getElementById('f-tipo'); const selFEnt = document.getElementById('f-entidad');
  const ajustarEntidadesRet = () => {
    selFEnt.querySelectorAll('option[data-tipo]').forEach((o) => { o.hidden = Boolean(selFTipo.value) && o.dataset.tipo !== selFTipo.value; });
    if (selFEnt.selectedOptions[0] && selFEnt.selectedOptions[0].hidden) { selFEnt.value = ''; filtrosRet.entidad_id = ''; }
  };
  selFTipo.addEventListener('change', ajustarEntidadesRet, true);
  ajustarEntidadesRet();
  const buscadorColab = conectarBuscadorColaborador(document.getElementById('r-colab-q'), document.getElementById('r-colab'), document.getElementById('r-colab-lista'), cat.colaboradores, {
    alAgregar: (escrito) => altaColaboradorRet(escrito),
  });
  // Alta rápida: si la persona no existe, se crea acá mismo y queda elegida en el formulario.
  async function altaColaboradorRet(escrito) {
    const nuevo = await dialogoNuevoColaborador(escrito);
    if (!nuevo) { document.getElementById('r-colab-q').focus(); return; }
    cat.colaboradores.push(nuevo);
    buscadorColab.cambiarLista(cat.colaboradores);
    buscadorColab.elegirId(nuevo.id);
    aviso(`${nuevo.nombre} quedó agregado como colaborador. Ahora completá la retención.`);
    document.getElementById('r-ent').focus();
  }
  document.getElementById('r-colab-nuevo').addEventListener('click', () => altaColaboradorRet(document.getElementById('r-colab').value ? '' : document.getElementById('r-colab-q').value));
  const selEnt = document.getElementById('r-ent');
  const chkMensual = document.getElementById('r-mensual');
  const campoBenef = document.getElementById('campo-benef');
  const chkTope = document.getElementById('r-tope');
  const esJudicial = () => selEnt.selectedOptions[0]?.dataset.tipo === 'judicial';
  selEnt.addEventListener('change', () => {
    const op = selEnt.selectedOptions[0];
    campoBenef.hidden = !esJudicial();
    document.getElementById('fila-mensual').hidden = !esJudicial();
    if (!esJudicial()) { chkMensual.checked = false; document.getElementById('campo-hasta').hidden = true; }
    const nota = document.getElementById('nota-mes');
    nota.hidden = !op?.value || esJudicial();
    nota.textContent = op?.dataset.pasa === '1'
      ? 'Lo que no se llegue a descontar este mes pasa solo al mes siguiente, hasta quedar en 0.'
      : 'Se cargan cada mes: no se repiten ni pasan el saldo solas al mes siguiente. Si quedó algo sin descontar, se carga en el mes nuevo.';
    mostrarCalculo();
  });
  const selCalculo = document.getElementById('r-calculo');
  function mostrarCalculo() {
    const c = selCalculo.value;
    document.getElementById('campos-pct').hidden = c !== 'porcentaje';
    document.getElementById('campo-regla').hidden = c !== 'otra';
    const conTope = c === 'porcentaje' && !esJudicial();
    document.getElementById('campo-tope').hidden = !conTope;
    if (!conTope) chkTope.checked = false;
    document.getElementById('importe-titulo').textContent = chkTope.checked ? 'Saldo total a descontar' : 'Importe total';
    document.getElementById('importe-obligatorio').hidden = c !== 'fijo' && !chkTope.checked;
    document.getElementById('importe-ayuda').hidden = c === 'fijo' || chkTope.checked;
    const nota = document.getElementById('nota-mes');
    if (chkTope.checked) nota.textContent = 'Lo que falte del saldo pasa solo al mes siguiente, hasta llegar a 0. No hace falta volver a cargarla cada mes.';
    else if (nota.textContent.startsWith('Lo que falte del saldo')) selEnt.dispatchEvent(new Event('change'));
  }
  selCalculo.addEventListener('change', mostrarCalculo);
  chkTope.addEventListener('change', mostrarCalculo);
  chkMensual.addEventListener('change', () => { document.getElementById('campo-hasta').hidden = !chkMensual.checked; });

  const lista = document.getElementById('lista-ret');
  const recargar = () => cargarEn(lista, async () => {
    const qs = new URLSearchParams(Object.entries(filtrosRet).filter(([, v]) => v));
    const filas = await api(`/api/retenciones?${qs}`);
    ultimasRet = filas;
    pintarTablaRet();
  });
  const btnPlanilla = document.getElementById('importar-planilla');
  if (btnPlanilla) conectarImportarPlanilla(btnPlanilla, cat, () => navegar());
  let ultimasRet = [];
  // Ordenar no vuelve a pedir los datos: reordena lo que ya está en pantalla.
  function pintarTablaRet() {
    const filas = ultimasRet;
    lista.innerHTML = tablaRetenciones(filas);
    conectarOrden(lista, ordenRet, RET_MAYOR_PRIMERO, pintarTablaRet);
    conectarDefinirImporte(lista, recargar);
    conectarEditarBeneficiario(lista, filas, recargar);
    lista.querySelectorAll('[data-editar]').forEach((b) => b.addEventListener('click', () => {
      const r = filas.find((x) => String(x.id) === b.dataset.editar);
      if (r) empezarEdicion(r);
    }));
    lista.querySelectorAll('[data-baja]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('¿Dejar de repetir esta retención? Desde el mes que viene no se crea más. Lo ya cargado queda igual.')) return;
      try { await api(`/api/retenciones/${b.dataset.baja}/baja`, { metodo: 'POST', cuerpo: {} }); aviso('Listo: no se repite más desde el mes que viene.'); recargar(); }
      catch (e) { if (e.validacion) aviso(e.message); else fallaEnLinea(lista, recargar); }
    }));
    lista.querySelectorAll('[data-eliminar]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('¿Eliminar esta retención? No tiene descuentos aplicados.')) return;
      try { await api(`/api/retenciones/${b.dataset.eliminar}`, { metodo: 'DELETE' }); aviso('Retención eliminada.'); recargar(); }
      catch (e) { if (e.validacion) aviso(e.message); else fallaEnLinea(lista, recargar); }
    }));
  }
  // Filtro por persona, y tocar el nombre en la tabla filtra por esa persona.
  const conRet = new Set((await api('/api/retenciones')).map((r) => String(r.colaborador_id)));
  if (!vigente()) return;
  const buscadorFiltro = conectarBuscadorColaborador(document.getElementById('f-colab-q'), document.getElementById('f-colab'), document.getElementById('f-colab-lista'),
    cat.colaboradores.filter((c) => conRet.has(String(c.id))), {
      sinResultado: 'No encontré a nadie con retenciones con eso.',
      alElegir: (c) => { filtrosRet.colaborador_id = c ? String(c.id) : ''; recargar(); },
    });
  document.getElementById('f-colab-q').addEventListener('input', (ev) => { if (!ev.target.value && filtrosRet.colaborador_id) { filtrosRet.colaborador_id = ''; recargar(); } });
  if (filtrosRet.colaborador_id) buscadorFiltro.elegirId(filtrosRet.colaborador_id);
  lista.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-filtrar-colab]'); if (!b) return;
    buscadorFiltro.elegirId(b.dataset.filtrarColab);
    document.getElementById('f-colab-q').closest('.filtros').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  conectarFiltros({ periodo: 'f-periodo', tipo: 'f-tipo', entidad_id: 'f-entidad', q: 'f-q' }, filtrosRet, recargar);
  recargar();

  const form = document.getElementById('form-ret');
  // ── Modo edición: el mismo formulario se llena con la retención elegida ──
  let editando = null;
  const poner = (sel, v) => { form.querySelector(sel).value = v ?? ''; };
  function limpiarFormulario() {
    ['#r-importe', '#r-regla', '#r-pct', '#r-base', '#r-concepto', '#r-exp', '#r-benef', '#r-benef-doc', '#r-benef-cobro', '#r-benef-cuenta', '#r-hasta'].forEach((x) => poner(x, ''));
    selCalculo.value = 'fijo'; mostrarCalculo();
    chkMensual.checked = false; document.getElementById('campo-hasta').hidden = true;
    buscadorColab.limpiar();
  }
  function empezarEdicion(r) {
    editando = r;
    limpiarFormulario();
    buscadorColab.elegirId(r.colaborador_id);
    selEnt.value = String(r.entidad_id); selEnt.dispatchEvent(new Event('change'));
    poner('#r-periodo', r.periodo);
    const fija = Boolean(r.mensual || r.origen_id);
    form.querySelector('#r-periodo').disabled = fija;
    if (r.porcentaje != null) {
      selCalculo.value = 'porcentaje';
      poner('#r-pct', String(r.porcentaje).replace('.', ','));
      poner('#r-base', r.base === 'liquido' ? 'Líquido' : r.base === 'nominal' ? 'Nominal' : '');
    } else if (r.regla) { selCalculo.value = 'otra'; poner('#r-regla', r.regla); }
    chkTope.checked = Boolean(r.tope);
    mostrarCalculo();
    poner('#r-importe', r.importe_total != null ? numeroPlano(r.importe_total) : '');
    poner('#r-concepto', r.concepto); poner('#r-exp', r.expediente);
    if (r.tipo === 'judicial') {
      poner('#r-benef', r.beneficiario === 'A completar' ? '' : r.beneficiario);
      poner('#r-benef-doc', r.beneficiario_doc); poner('#r-benef-cobro', r.beneficiario_cobro); poner('#r-benef-cuenta', r.beneficiario_cuenta);
    }
    document.getElementById('fila-mensual').hidden = true;
    document.getElementById('campo-cargo').hidden = true;
    document.getElementById('titulo-form-ret').textContent = 'Editar retención';
    const av = document.getElementById('aviso-edicion');
    av.innerHTML = `Estás corrigiendo la retención de <strong>${esc(r.colaborador)}</strong> · ${esc(r.entidad)} · ${esc(nombreMes(r.periodo).toLowerCase())}.`
      + (r.cantidad_descuentos ? ` Ya tiene ${r.cantidad_descuentos === 1 ? '1 descuento' : `${r.cantidad_descuentos} descuentos`}: siguen aplicados y el total no puede quedar por debajo de ${moneda(r.descontado_real)}.` : '')
      + (fija ? ' Como se repite cada mes, el período no se puede cambiar.' : '');
    av.hidden = false;
    form.querySelector('#r-guardar').textContent = 'Guardar cambios';
    form.querySelector('#r-cancelar-edicion').hidden = false;
    form.querySelector('.zona-mensaje').innerHTML = '';
    document.getElementById('tarjeta-form-ret').classList.add('en-edicion');
    document.getElementById('tarjeta-form-ret').scrollIntoView({ behavior: 'smooth', block: 'start' });
    form.querySelector('#r-colab-q').focus({ preventScroll: true });
  }
  function terminarEdicion() {
    editando = null;
    limpiarFormulario();
    form.querySelector('#r-periodo').disabled = false;
    poner('#r-periodo', cat.mes_trabajo || mesActual());
    document.getElementById('campo-cargo').hidden = false;
    selEnt.value = ''; selEnt.dispatchEvent(new Event('change'));
    document.getElementById('titulo-form-ret').textContent = 'Cargar retención';
    document.getElementById('aviso-edicion').hidden = true;
    form.querySelector('#r-guardar').textContent = 'Guardar retención';
    form.querySelector('#r-cancelar-edicion').hidden = true;
    form.querySelector('.zona-mensaje').innerHTML = '';
    document.getElementById('tarjeta-form-ret').classList.remove('en-edicion');
  }
  form.querySelector('#r-cancelar-edicion').addEventListener('click', terminarEdicion);

  manejarEnvio(form, {
    enviar: async () => {
      const textoImporte = form.querySelector('#r-importe').value.trim();
      const importe = textoImporte ? leerImporte(textoImporte) : null;
      const calculo = selCalculo.value;
      const pct = Number(form.querySelector('#r-pct').value.trim().replace(',', '.'));
      const base = form.querySelector('#r-base').value;
      if (calculo === 'porcentaje' && !(pct > 0 && pct <= 100)) throw errorLocal('Ingresá el porcentaje a retener, por ejemplo 20.');
      if (calculo === 'porcentaje' && !base) throw errorLocal('Indicá si el porcentaje es sobre el sueldo nominal o el líquido.');
      const regla = calculo === 'porcentaje' ? `${String(pct).replace('.', ',')}% ${base}` : calculo === 'otra' ? form.querySelector('#r-regla').value.trim() : '';
      if (calculo === 'otra' && !regla) throw errorLocal('Escribí la regla, por ejemplo "1,5 BPC".');
      if (!form.querySelector('#r-colab').value) throw errorLocal('Buscá el colaborador por cédula o nombre y elegilo de la lista.');
      if (!selEnt.value) throw errorLocal('Elegí la entidad acreedora.');
      if (!form.querySelector('#r-periodo').value) throw errorLocal('Elegí el período.');
      if (importe == null && !regla) throw errorLocal('Ingresá el importe total.');
      if (chkTope.checked && importe == null) throw errorLocal('Ingresá el saldo total a descontar, por ejemplo 50.000.');
      if (importe != null && !(importe > 0)) throw errorLocal('Ingresá un importe total válido, por ejemplo 2.000 o 2.000,50.');
      if (esJudicial() && !form.querySelector('#r-benef').value.trim()) throw errorLocal('El beneficiario es obligatorio en las retenciones judiciales.');
      if (!editando && !form.querySelector('#r-cargo').value.trim()) throw errorLocal('Indicá quién carga la retención.');
      const cuerpo = {
        colaborador_id: Number(form.querySelector('#r-colab').value),
        entidad_id: Number(selEnt.value),
        periodo: form.querySelector('#r-periodo').value,
        importe_total: importe,
        regla,
        tope: chkTope.checked && calculo === 'porcentaje',
        mensual: chkMensual.checked,
        hasta: chkMensual.checked ? form.querySelector('#r-hasta').value : '',
        concepto: form.querySelector('#r-concepto').value,
        expediente: form.querySelector('#r-exp').value,
        ...(esJudicial() ? leerBeneficiario(form, 'r') : { beneficiario: null }),
        cargado_por: form.querySelector('#r-cargo').value,
      };
      if (editando) {
        await api(`/api/retenciones/${editando.id}/editar`, { metodo: 'POST', cuerpo });
        return;
      }
      await api('/api/retenciones', { metodo: 'POST', cuerpo });
      recordar.guardar('cargo', form.querySelector('#r-cargo').value.trim());
    },
    alTerminar: async () => {
      if (editando) {
        aviso('Cambios guardados.');
        terminarEdicion();
      } else {
        aviso('Retención guardada.');
        limpiarFormulario();
      }
      form.querySelector('#r-colab-q').focus();
      recargar();
    },
  });
}

const ordenRet = { col: 'colaborador', dir: 1 };
const COLUMNAS_RET = [
  ['periodo', 'Período', (r) => r.periodo], ['colaborador', 'Colaborador', (r) => r.colaborador], ['entidad', 'Entidad', (r) => r.entidad],
  ['concepto', 'Concepto / Expediente', (r) => r.concepto || r.expediente || ''], ['beneficiario', 'Beneficiario', (r) => (r.tipo === 'judicial' ? r.beneficiario || '' : '')],
  ['total', 'Total', (r) => r.importe_total ?? -1, 'num'], ['descontado', 'Descontado', (r) => r.descontado || 0, 'num'],
  ['pendiente', 'Falta descontar', (r) => (r.a_definir || r.sin_tope ? -1 : r.pendiente), 'num'], ['cargado_por', 'Cargó', (r) => r.cargado_por || ''],
];
const RET_MAYOR_PRIMERO = ['periodo', 'total', 'descontado', 'pendiente'];

function tablaRetenciones(filasSinOrden) {
  if (!filasSinOrden.length) return '<div class="tabla-contenedor"><p class="vacio">No hay retenciones con estos filtros.</p></div>';
  const filas = ordenarFilas(filasSinOrden, COLUMNAS_RET, ordenRet, (a, b) => a.colaborador.localeCompare(b.colaborador, 'es') || b.periodo.localeCompare(a.periodo) || a.id - b.id);
  const suma = (k) => filas.reduce((a, x) => a + (x[k] || 0), 0);
  return `<div class="tabla-contenedor"><table class="tabla-ret">
    <thead><tr>${COLUMNAS_RET.map((c) => thOrdenable(c, ordenRet)).join('')}<th></th></tr></thead>
    <tbody>${filas.map((r) => `<tr>
      <td>${esc(mesCorto(r.periodo))}</td>
      <td><button class="enlace enlace-izq" type="button" data-filtrar-colab="${r.colaborador_id}" title="Ver solo las retenciones de esta persona">${esc(r.colaborador)}</button><span class="sec">CI ${esc(cedula(r.cedula))}</span></td>
      <td>${esc(r.entidad)}<span class="sec">${etiquetaTipo(r.tipo)}${r.repite ? ' <span class="etiqueta-tipo mensual">Mensual</span>' : ''}</span></td>
      <td>${esc(r.concepto) || '—'}${r.expediente ? `<span class="sec">${esc(r.expediente)}</span>` : ''}</td>
      <td>${r.tipo === 'judicial' ? `${r.beneficiario === 'A completar' ? '<span class="etiqueta-tipo a-definir">A completar</span>' : esc(r.beneficiario)}${detalleBeneficiario(r) ? `<span class="sec">${detalleBeneficiario(r)}</span>` : ''}
        <button class="enlace" type="button" data-benef="${r.id}">${r.beneficiario === 'A completar' ? 'Completar' : 'Editar'}</button>` : '<span class="sec">—</span>'}</td>
      <td class="num">${celdaTotal(r)}</td>
      <td class="num">${moneda(r.descontado)}</td>
      <td class="num">${celdaFalta(r)}</td>
      <td>${esc(r.cargado_por)}<span class="sec">${fecha(r.creado_en)}</span></td>
      <td><button class="boton chico secundario" type="button" data-editar="${r.id}">Editar</button>
        ${r.cantidad_descuentos === 0 ? `<button class="boton chico peligro" type="button" data-eliminar="${r.id}">Eliminar</button>`
        : (r.completa || r.a_definir ? '' : `<a class="boton chico secundario" href="#/descuentos?retencion=${r.id}">Descontar</a>`)}
        ${r.a_definir ? `<button class="boton chico ambar" type="button" ${atributosDefinir(r)}>Definir importe</button>` : ''}
        ${r.repite ? `<button class="boton chico secundario" type="button" data-baja="${r.id}" title="Dejar de repetir cada mes">Dar de baja</button>` : ''}</td>
    </tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="5">Total (${filas.length})</td><td class="num">${moneda(suma('importe_total'))}</td>
      <td class="num">${moneda(suma('descontado'))}</td><td class="num">${moneda(suma('pendiente'))}</td><td colspan="2"></td></tr></tfoot>
  </table></div>`;
}

function celdaTotal(r) {
  if (r.sin_tope) return `${etiquetaRegla(r)}<span class="sec">sin tope</span>`;
  if (r.tope) return `${etiquetaRegla(r)}<span class="sec">deuda ${moneda(r.importe_total)}</span>`;
  if (r.a_definir) return `<span class="etiqueta-tipo a-definir">A definir</span><span class="sec">${etiquetaRegla(r)}</span>`;
  return `${moneda(r.importe_total)}${r.regla ? `<span class="sec">${etiquetaRegla(r)}</span>` : ''}`;
}
function celdaFalta(r) {
  if (r.a_definir || r.sin_tope) return '<span class="sec">—</span>';
  return r.completa ? '<span class="etiqueta-tipo completa">Completa</span>' : moneda(r.pendiente);
}

// Vincula inputs de filtro a un objeto de estado y recarga con una pequeña espera al escribir.
function conectarFiltros(mapa, destino, recargar) {
  let espera;
  for (const [clave, id] of Object.entries(mapa)) {
    const el = document.getElementById(id);
    const actualizar = () => { destino[clave] = el.value.trim(); clearTimeout(espera); espera = setTimeout(recargar, el.type === 'search' ? 250 : 0); };
    el.addEventListener(el.type === 'search' ? 'input' : 'change', actualizar);
  }
}

// ── Descuentos ──

const filtrosDesc = { colaborador_id: '', retencion_id: '', periodo: null, mes: '', tipo_retencion: '', entidad_id: '', tipo_descuento: '', empresa_id: '', q: '' };

async function vistaDescuentos(params, vigente) {
  const [cat, rets] = await Promise.all([api('/api/catalogos'), api('/api/retenciones')]);
  if (!vigente()) return;
  let retenciones = rets;
  const preRet = retenciones.find((r) => String(r.id) === params.get('retencion'));
  // Se descuenta solo sobre las retenciones del mes de trabajo: ni las de meses anteriores ni las de los siguientes.
  const mesDesc = cat.mes_trabajo;
  // Además entran los saldos de Otros descuentos que quedaron de meses anteriores (los completados ya no aparecen).
  const esSaldo = (r) => r.periodo < mesDesc && (r.pasa_saldo || r.tope) && !r.sin_tope && r.pendiente > 0;
  const delMes = (r) => (r.periodo === mesDesc && abierta(r)) || esSaldo(r);
  // El histórico arranca mostrando las retenciones del mes de trabajo; las completadas quedan en el mes en que se completaron.
  if (filtrosDesc.periodo === null) filtrosDesc.periodo = mesDesc;

  $app.innerHTML = `
    <div class="encabezado"><div><h1>Descuentos</h1><p>Lo que efectivamente se le descontó a cada colaborador. Nunca puede superar el total de la retención.</p></div>
      ${LOCAL && tienePerfil('admin', 'retenciones', 'descuentos') ? '<button class="boton secundario" type="button" id="importar-descuentos">Importar descuentos de Excel</button>' : ''}</div>
    <div class="apilado">
      <section class="tarjeta">
        <h2>Registrar descuento · ${esc(nombreMes(mesDesc))}</h2>
        <form class="formulario form-ancho form-desc" id="form-desc" novalidate>
          <div class="campo buscador"><label for="d-colab-q">Persona <span class="obligatorio">*</span></label>
            <input id="d-colab-q" autocomplete="off" spellcheck="false" placeholder="Escribí la cédula o el nombre" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="d-colab-lista">
            <input type="hidden" id="d-colab">
            <ul class="sugerencias" id="d-colab-lista" role="listbox" hidden></ul>
            <span class="ayuda">Aparecen solo las personas con retenciones de ${esc(nombreMes(mesDesc).toLowerCase())} pendientes.</span>
            <button type="button" class="enlace-boton" id="d-colab-nuevo">+ Agregar colaborador nuevo</button></div>
          <div class="campo ancho2"><label for="d-ret">Retención <span class="obligatorio">*</span></label>
            <select id="d-ret" required disabled><option value="">Elegí primero la persona</option></select>
            <span class="ayuda" id="d-ret-ayuda"></span></div>
          <div class="fila">
            <div class="campo"><label for="d-importe">Importe <span class="obligatorio">*</span></label>
              <input id="d-importe" inputmode="decimal" placeholder="0,00" autocomplete="off" required>
              <span class="error-campo" id="d-importe-error" hidden></span></div>
            <div class="campo"><label for="d-tipo">Tipo <span class="obligatorio">*</span></label>
              <select id="d-tipo" required><option value="">Elegí…</option>${cat.tiposDescuento.map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
          </div>
          <div class="campo"><label for="d-empresa">Empresa donde se retuvo <span class="obligatorio">*</span></label>
            <select id="d-empresa" required><option value="">Elegí…</option>
              ${cat.empresas.map((e) => `<option value="${e.id}">${esc(e.nombre)}</option>`).join('')}</select></div>
          <div class="fila">
            <div class="campo"><label for="d-quien">Descontado por <span class="obligatorio">*</span></label>
              <input id="d-quien" maxlength="80" value="${esc(recordar.leer('quien') || usuarioSesion())}" required></div>
            <div class="campo"><label for="d-fecha">Fecha <span class="obligatorio">*</span></label>
              <input type="date" id="d-fecha" value="${hoy()}" required></div>
          </div>
          <div class="zona-mensaje"></div>
          <div class="acciones"><button class="boton" type="submit">Registrar descuento</button></div>
        </form>
      </section>

      <section class="tarjeta">
        <h2>Histórico de descuentos</h2>
        <div class="filtros">
          <div class="campo buscador"><label for="h-colab-q">Persona</label>
            <input id="h-colab-q" type="search" autocomplete="off" spellcheck="false" placeholder="Cédula o nombre" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="h-colab-lista">
            <input type="hidden" id="h-colab"><ul class="sugerencias" id="h-colab-lista" role="listbox" hidden></ul></div>
          <div class="campo"><label for="h-ret">Retención</label><select id="h-ret" disabled><option value="">Elegí primero la persona</option></select></div>
          <div class="campo"><label for="h-periodo">Mes de la retención</label><input type="month" id="h-periodo" value="${esc(filtrosDesc.periodo)}"></div>
          <div class="campo"><label for="h-mes">Fecha del descuento (mes)</label><input type="month" id="h-mes" value="${esc(filtrosDesc.mes)}"></div>
          <div class="campo"><label for="h-tipo-ret">Tipo de retención</label><select id="h-tipo-ret"><option value="">Todas</option>${Object.entries(tipoTxt).map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select></div>
          <div class="campo"><label for="h-entidad">Entidad</label><select id="h-entidad"><option value="">Todas</option>${cat.entidades.map((e) => `<option value="${e.id}" data-tipo="${esc(e.tipo)}">${esc(e.nombre)}</option>`).join('')}</select></div>
          <div class="campo"><label for="h-tipo">Quincena / tipo</label><select id="h-tipo"><option value="">Todos</option>${cat.tiposDescuento.map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
          <div class="campo"><label for="h-empresa">Empresa</label><select id="h-empresa"><option value="">Todas</option>${cat.empresas.map((e) => `<option value="${e.id}">${esc(e.nombre)}</option>`).join('')}</select></div>
          <div class="campo ancho"><label for="h-q">Buscar</label><input id="h-q" type="search" placeholder="Nombre, CI, entidad, concepto" value="${esc(filtrosDesc.q)}"></div>
        </div>
        <div class="acciones-export"><button class="boton secundario chico" type="button" id="exportar-personas" title="Documento, nombre y tipo de cada persona con retención en el mes (tenga o no descuentos cargados), con el detalle de lo judicial: porcentaje, nominal o líquido, BPC o monto">Exportar personas con retención del mes</button></div>
        <div id="resumen-ret"></div>
        <div id="lista-desc"><p class="cargando">Cargando…</p></div>
      </section>
    </div>`;

  document.getElementById('h-tipo').value = filtrosDesc.tipo_descuento;
  document.getElementById('h-tipo-ret').value = filtrosDesc.tipo_retencion;
  document.getElementById('h-entidad').value = filtrosDesc.entidad_id;
  // La lista de entidades muestra solo las del tipo de retención elegido.
  const selTipoRet = document.getElementById('h-tipo-ret'); const selEnt = document.getElementById('h-entidad');
  const ajustarEntidades = () => {
    selEnt.querySelectorAll('option[data-tipo]').forEach((o) => { o.hidden = Boolean(selTipoRet.value) && o.dataset.tipo !== selTipoRet.value; });
    if (selEnt.selectedOptions[0] && selEnt.selectedOptions[0].hidden) { selEnt.value = ''; filtrosDesc.entidad_id = ''; }
  };
  selTipoRet.addEventListener('change', ajustarEntidades, true);
  ajustarEntidades();
  document.getElementById('h-empresa').value = filtrosDesc.empresa_id;

  const btnImpDesc = document.getElementById('importar-descuentos');
  if (btnImpDesc) conectarImportarDescuentos(btnImpDesc, cat, () => navegar());

  const form = document.getElementById('form-desc');
  const selColab = form.querySelector('#d-colab');
  const selRet = form.querySelector('#d-ret');
  const ayudaRet = form.querySelector('#d-ret-ayuda');
  const inImporte = form.querySelector('#d-importe');
  const errImporte = form.querySelector('#d-importe-error');
  const botonGuardar = form.querySelector('button[type="submit"]');

  const retElegida = () => retenciones.find((r) => String(r.id) === selRet.value);

  const buscadorPersona = conectarBuscadorColaborador(form.querySelector('#d-colab-q'), selColab, form.querySelector('#d-colab-lista'), [], {
    alElegir: () => llenarRetenciones(),
    sinResultado: `No encontré a nadie con eso entre las personas con retenciones de ${nombreMes(mesDesc).toLowerCase()} pendientes.`,
    alAgregar: (escrito) => agregarColaborador(escrito),
  });
  // Alta rápida: la persona nueva todavía no tiene retenciones, así que no aparece para descontar hasta que se le cargue una.
  async function agregarColaborador(escrito) {
    const nuevo = await dialogoNuevoColaborador(escrito);
    if (!nuevo) { form.querySelector('#d-colab-q').focus(); return; }
    cat.colaboradores.push(nuevo);
    buscadorPersona.limpiar();
    llenarRetenciones();
    aviso(`${nuevo.nombre} quedó agregado como colaborador. Para descontarle, primero cargale la retención en Retenciones recibidas.`);
  }
  form.querySelector('#d-colab-nuevo').addEventListener('click', () => agregarColaborador(selColab.value ? '' : form.querySelector('#d-colab-q').value));
  function llenarPersonas() {
    const conPendientes = new Set(retenciones.filter(delMes).map((r) => r.colaborador_id));
    buscadorPersona.cambiarLista(cat.colaboradores.filter((c) => conPendientes.has(c.id)));
  }

  function llenarRetenciones(preferida) {
    const propias = retenciones.filter((r) => String(r.colaborador_id) === selColab.value && delMes(r));
    selRet.disabled = !propias.length;
    selRet.innerHTML = propias.length
      ? (propias.length > 1 ? '<option value="">Elegí…</option>' : '') + propias.map((r) =>
        `<option value="${r.id}">${esc(r.entidad)} · ${r.tope ? esc(textoPct(r)) : esSaldo(r) ? `saldo de ${esc(mesCorto(r.periodo))}` : esc(mesCorto(r.periodo))}${r.concepto ? ' · ' + esc(r.concepto) : ''} — ${r.sin_tope ? `${esc(textoPct(r))}, sin tope` : r.tope ? `saldo de la deuda ${moneda(r.pendiente)}` : `falta ${moneda(r.pendiente)}`}</option>`).join('')
      : `<option value="">${selColab.value ? `Sin retenciones de ${mesCorto(mesDesc)} pendientes` : 'Elegí primero la persona'}</option>`;
    if (preferida && propias.some((r) => r.id === preferida)) selRet.value = String(preferida);
    actualizarAyuda();
  }

  function actualizarAyuda() {
    const r = retElegida();
    ayudaRet.innerHTML = r && r.tope
      ? `Retener ${etiquetaRegla(r)} · Ingresá lo que se logró descontar. Se resta del saldo de la deuda: <strong>${moneda(r.pendiente)}</strong> (de ${moneda(r.importe_total)}).`
      : r && r.sin_tope
      ? `Retener ${etiquetaRegla(r)} · Ingresá lo que se logró descontar en esta empresa. Ya descontado: <strong>${moneda(r.descontado_real)}</strong>${r.empresas ? ` (${esc(r.empresas)})` : ''}.`
      : r
      ? `Total ${moneda(r.importe_total)} · descontado ${moneda(r.descontado_real)} · <strong>máximo a descontar ${moneda(r.pendiente)}</strong>
         <button type="button" class="boton chico secundario" id="usar-saldo" style="margin-left:6px">Usar saldo</button>`
      : '';
    const usar = document.getElementById('usar-saldo');
    if (usar) usar.addEventListener('click', () => { inImporte.value = numeroPlano(r.pendiente); validarImporte(); });
    validarImporte();
  }

  // Control en pantalla de la regla de tope (la base también lo controla).
  function validarImporte() {
    const r = retElegida();
    const texto = inImporte.value.trim();
    const valor = leerImporte(texto);
    let msg = '';
    if (texto && !(valor > 0)) msg = 'Importe no válido. Ej.: 1.500 o 1.500,50';
    else if (r && !r.sin_tope && valor > r.pendiente) msg = `Supera lo que falta descontar (${moneda(r.pendiente)}).`;
    errImporte.textContent = msg;
    errImporte.hidden = !msg;
    inImporte.setAttribute('aria-invalid', msg ? 'true' : 'false');
    botonGuardar.disabled = Boolean(msg);
    return !msg;
  }

  selRet.addEventListener('change', actualizarAyuda);
  inImporte.addEventListener('input', validarImporte);

  llenarPersonas();
  if (preRet && delMes(preRet)) {
    buscadorPersona.elegirId(preRet.colaborador_id);
    llenarRetenciones(preRet.id);
    inImporte.focus();
  } else {
    llenarRetenciones();
    if (preRet && preRet.periodo !== mesDesc && !esSaldo(preRet)) aviso(`Esa retención es de ${nombreMes(preRet.periodo).toLowerCase()}. En Descuentos se cargan solo las de ${nombreMes(mesDesc).toLowerCase()}.`);
  }

  const lista = document.getElementById('lista-desc');
  let ultimasFilasDesc = [];
  // Ordenar no vuelve a pedir los datos: reordena lo que ya está en pantalla.
  function pintarTablaDesc() {
    lista.innerHTML = tablaDescuentos(ultimasFilasDesc);
    conectarOrden(lista, ordenDesc, DESC_MAYOR_PRIMERO, pintarTablaDesc);
    conectarEliminarDesc();
  }
  const recargarLista = () => cargarEn(lista, async () => {
    const qs = new URLSearchParams(Object.entries(filtrosDesc).filter(([, v]) => v));
    const filas = await api(`/api/descuentos?${qs}`);
    ultimasFilasDesc = filas;
    pintarTablaDesc();
  });
  document.getElementById('exportar-personas').addEventListener('click', async (ev) => {
    const boton = ev.currentTarget;
    const mes = filtrosDesc.periodo || mesDesc;
    const qs = new URLSearchParams(Object.entries({ ...filtrosDesc, periodo: '', mes }).filter(([, v]) => v));
    boton.disabled = true;
    try { await descargarArchivo(`/api/descuentos/personas?${qs}`, `Personas con retencion ${mes}.xlsx`); }
    catch (e) { aviso(e.validacion ? e.message : 'No se pudo armar el Excel. Probá de nuevo.'); }
    finally { boton.disabled = false; }
  });
  function conectarEliminarDesc() {
    lista.querySelectorAll('[data-eliminar]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('¿Eliminar este descuento? El importe vuelve a quedar pendiente en la retención.')) return;
      try {
        await api(`/api/descuentos/${b.dataset.eliminar}`, { metodo: 'DELETE' });
        aviso('Descuento eliminado.');
        await refrescarRetenciones();
        recargarLista();
      } catch (e) { if (e.validacion) aviso(e.message); else fallaEnLinea(lista, recargarLista); }
    }));
  }

  async function refrescarRetenciones() {
    retenciones = await api('/api/retenciones');
    const elegida = selRet.value ? Number(selRet.value) : null;
    llenarPersonas();
    llenarRetenciones(elegida);
  }

  // Filtro por una retención puntual: primero la persona, después cuál de sus retenciones.
  const selHRet = document.getElementById('h-ret');
  const hColab = document.getElementById('h-colab');
  const resumenRet = document.getElementById('resumen-ret');
  const etiquetaRet = (r) => `${r.entidad} · ${mesCorto(r.periodo)}${r.concepto ? ` · ${r.concepto}` : ''}${r.importe_total != null ? ` · ${moneda(r.importe_total)}` : ' · por porcentaje'}`;
  const llenarRetHist = () => {
    const id = filtrosDesc.colaborador_id;
    const suyas = id ? retenciones.filter((r) => String(r.colaborador_id) === String(id)).sort((a, b) => b.periodo.localeCompare(a.periodo) || a.entidad.localeCompare(b.entidad, 'es')) : [];
    selHRet.disabled = !id;
    selHRet.innerHTML = id ? `<option value="">Todas las de la persona (${suyas.length})</option>${suyas.map((r) => `<option value="${r.id}">${esc(etiquetaRet(r))}</option>`).join('')}` : '<option value="">Elegí primero la persona</option>';
    if (!suyas.some((r) => String(r.id) === String(filtrosDesc.retencion_id))) filtrosDesc.retencion_id = '';
    selHRet.value = filtrosDesc.retencion_id;
  };
  const pintarResumenRet = () => {
    const r = retenciones.find((x) => String(x.id) === String(filtrosDesc.retencion_id));
    if (!r) { resumenRet.innerHTML = ''; return; }
    const desc = r.descontado_real ?? r.descontado ?? 0;
    resumenRet.innerHTML = `<div class="resumen-ret">
      <div><strong>${esc(r.colaborador)}</strong><span class="sec">CI ${esc(cedula(r.cedula))} · ${esc(etiquetaRet(r))}${r.beneficiario && r.beneficiario !== 'A completar' ? ` · Beneficiario: ${esc(r.beneficiario)}` : ''}</span></div>
      <div class="cifra"><span class="sec">Total</span>${r.importe_total != null ? moneda(r.importe_total) : 'Por porcentaje'}</div>
      <div class="cifra"><span class="sec">Descontado</span>${moneda(desc)}</div>
      <div class="cifra"><span class="sec">Falta</span>${r.importe_total == null ? '—' : r.pendiente <= 0 ? '<span class="etiqueta-tipo completa">Completa</span>' : moneda(r.pendiente)}</div>
      <button class="boton chico secundario" type="button" id="quitar-ret">Ver todas</button></div>`;
    resumenRet.querySelector('#quitar-ret').addEventListener('click', () => { filtrosDesc.retencion_id = ''; selHRet.value = ''; pintarResumenRet(); recargarLista(); });
  };
  const conRetenciones = new Set(retenciones.map((r) => String(r.colaborador_id)));
  const buscadorHist = conectarBuscadorColaborador(document.getElementById('h-colab-q'), hColab, document.getElementById('h-colab-lista'),
    cat.colaboradores.filter((c) => conRetenciones.has(String(c.id))), {
      sinResultado: 'No encontré a nadie con retenciones con eso.',
      alElegir: (c) => { filtrosDesc.colaborador_id = c ? String(c.id) : ''; filtrosDesc.retencion_id = ''; llenarRetHist(); pintarResumenRet(); recargarLista(); },
    });
  document.getElementById('h-colab-q').addEventListener('input', (ev) => { if (!ev.target.value) { filtrosDesc.colaborador_id = ''; filtrosDesc.retencion_id = ''; llenarRetHist(); pintarResumenRet(); recargarLista(); } });
  selHRet.addEventListener('change', () => { filtrosDesc.retencion_id = selHRet.value; pintarResumenRet(); recargarLista(); });
  if (filtrosDesc.colaborador_id) {
    const guardada = filtrosDesc.retencion_id;
    buscadorHist.elegirId(filtrosDesc.colaborador_id);
    filtrosDesc.retencion_id = guardada; llenarRetHist(); pintarResumenRet();
  } else llenarRetHist();
  // Desde la tabla: tocar la retención la filtra.
  lista.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-filtrar-ret]'); if (!b) return;
    const r = retenciones.find((x) => String(x.id) === b.dataset.filtrarRet); if (!r) return;
    filtrosDesc.retencion_id = String(r.id);
    buscadorHist.elegirId(r.colaborador_id); filtrosDesc.retencion_id = String(r.id); selHRet.value = String(r.id);
    pintarResumenRet(); recargarLista();
    resumenRet.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });

  conectarFiltros({ periodo: 'h-periodo', mes: 'h-mes', tipo_retencion: 'h-tipo-ret', entidad_id: 'h-entidad', tipo_descuento: 'h-tipo', empresa_id: 'h-empresa', q: 'h-q' }, filtrosDesc, recargarLista);
  recargarLista();

  manejarEnvio(form, {
    enviar: async () => {
      const r = retElegida();
      const importe = leerImporte(inImporte.value);
      if (!r) throw errorLocal('Elegí la persona y la retención.');
      if (!(importe > 0)) throw errorLocal('Ingresá un importe válido mayor a cero.');
      if (!r.sin_tope && importe > r.pendiente) throw errorLocal(`No se puede descontar más de lo que falta (${moneda(r.pendiente)}).`);
      if (!form.querySelector('#d-tipo').value) throw errorLocal('Elegí el tipo de descuento.');
      if (!form.querySelector('#d-empresa').value) throw errorLocal('Elegí la empresa donde se retuvo.');
      if (!form.querySelector('#d-quien').value.trim()) throw errorLocal('Indicá quién hizo el descuento.');
      if (!form.querySelector('#d-fecha').value) throw errorLocal('Indicá la fecha.');
      await api('/api/descuentos', { metodo: 'POST', cuerpo: {
        retencion_id: r.id,
        importe,
        tipo: form.querySelector('#d-tipo').value,
        empresa_id: Number(form.querySelector('#d-empresa').value),
        descontado_por: form.querySelector('#d-quien').value,
        fecha: form.querySelector('#d-fecha').value,
      } });
      recordar.guardar('quien', form.querySelector('#d-quien').value.trim());
    },
    alTerminar: async () => {
      aviso('Descuento registrado.');
      inImporte.value = '';
      await refrescarRetenciones().catch(() => {});
      recargarLista();
    },
  });
}

// Tablas que se ordenan tocando el título de la columna (una vez de la A a la Z, otra vez al revés).
// Cada columna: [clave, título, valor(fila), clase]. Las de fechas y montos empiezan de mayor a menor.
function ordenarFilas(filas, columnas, orden, desempate) {
  const c = columnas.find((x) => x[0] === orden.col) || columnas[0];
  const v = c[2];
  return [...filas].sort((a, b) => {
    const x = v(a); const y = v(b);
    const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'es', { sensitivity: 'base', numeric: true });
    return r * orden.dir || desempate(a, b);
  });
}
function thOrdenable([col, titulo, , clase], orden) {
  const activa = orden.col === col;
  return `<th class="${clase || ''} ordenable"${activa ? ` aria-sort="${orden.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button type="button" data-ordenar="${col}" title="Ordenar por ${titulo.toLowerCase()}">${titulo}<span class="flecha">${activa ? (orden.dir > 0 ? '▲' : '▼') : '↕'}</span></button></th>`;
}
function conectarOrden(contenedor, orden, deMayorAMenor, repintar) {
  contenedor.querySelectorAll('[data-ordenar]').forEach((b) => b.addEventListener('click', () => {
    const col = b.dataset.ordenar;
    if (orden.col === col) orden.dir *= -1;
    else { orden.col = col; orden.dir = deMayorAMenor.includes(col) ? -1 : 1; }
    repintar();
    const nuevo = contenedor.querySelector(`[data-ordenar="${col}"]`); if (nuevo) nuevo.focus();
  }));
}

const ordenDesc = { col: 'fecha', dir: -1 };
const COLUMNAS_DESC = [
  ['fecha', 'Fecha', (d) => d.fecha], ['colaborador', 'Colaborador', (d) => d.colaborador], ['retencion', 'Retención', (d) => `${d.entidad} ${d.periodo}`],
  ['tipo', 'Tipo', (d) => d.tipo], ['empresa', 'Empresa', (d) => d.empresa], ['importe', 'Importe', (d) => d.importe, 'num'],
  ['saldo_despues', 'Saldo luego', (d) => d.saldo_despues ?? -1, 'num'], ['saldo_actual', 'Saldo pendiente', (d) => d.saldo_actual ?? -1, 'num'], ['descontado_por', 'Descontó', (d) => d.descontado_por || ''],
];
const DESC_MAYOR_PRIMERO = ['fecha', 'importe', 'saldo_despues', 'saldo_actual'];

function tablaDescuentos(filasSinOrden) {
  if (!filasSinOrden.length) return '<div class="tabla-contenedor"><p class="vacio">No hay descuentos con estos filtros.</p></div>';
  const filas = ordenarFilas(filasSinOrden, COLUMNAS_DESC, ordenDesc, (a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
  const total = filas.reduce((a, x) => a + x.importe, 0);
  return `<div class="tabla-contenedor"><table class="tabla-ret">
    <thead><tr>${COLUMNAS_DESC.map((c) => thOrdenable(c, ordenDesc)).join('')}<th></th></tr></thead>
    <tbody>${filas.map((d) => `<tr>
      <td>${fecha(d.fecha)}</td>
      <td>${esc(d.colaborador)}<span class="sec">CI ${esc(cedula(d.cedula))}</span></td>
      <td><button class="enlace" type="button" data-filtrar-ret="${d.retencion_id}" title="Ver solo los descuentos de esta retención">${esc(d.entidad)} · ${esc(mesCorto(d.periodo))}</button><span class="sec">${esc(d.concepto)}${d.beneficiario ? ' · ' + esc(d.beneficiario) : ''}</span></td>
      <td>${esc(d.tipo)}</td>
      <td>${esc(d.empresa)}</td>
      <td class="num">${moneda(d.importe)}</td>
      <td class="num">${d.saldo_despues == null ? '<span class="sec">sin tope</span>' : moneda(d.saldo_despues)}</td>
      <td class="num">${d.saldo_actual == null ? '<span class="sec">—</span>' : d.saldo_actual <= 0 ? '<span class="etiqueta-tipo completa">Completa</span>' : moneda(d.saldo_actual)}</td>
      <td>${esc(d.descontado_por)}</td>
      <td><button class="boton chico peligro" type="button" data-eliminar="${d.id}" title="Eliminar descuento">Eliminar</button></td>
    </tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="5">Total descontado (${filas.length})</td><td class="num">${moneda(total)}</td><td colspan="4"></td></tr></tfoot>
  </table></div>`;
}

// ── Pagos a las entidades ──

let mesPagos = null;

function leerArchivoBase64(archivo) {
  return new Promise((ok, mal) => {
    const lector = new FileReader();
    lector.onload = () => ok(String(lector.result).replace(/^data:[^,]*,/, ''));
    lector.onerror = () => mal(errorLocal('No se pudo leer el archivo.'));
    lector.readAsDataURL(archivo);
  });
}
async function archivosComprobante(input) {
  const lista = [...(input.files || [])];
  if (lista.length > 10) throw errorLocal('Podés adjuntar hasta 10 comprobantes por vez.');
  const grande = lista.find((a) => a.size > 10 * 1024 * 1024);
  if (grande) throw errorLocal(`El comprobante ${grande.name} es muy grande: el máximo es 10 MB por archivo.`);
  return Promise.all(lista.map(async (a) => ({ nombre: a.name, tipo: a.type, base64: await leerArchivoBase64(a) })));
}
// Los pagos viejos tenían un solo comprobante en "comprobante".
const comprobantesDe = (p) => p.comprobantes || (p.comprobante ? [p.comprobante] : []);

async function vistaPagos(_params, vigente) {
  const d = await api(`/api/pagos${mesPagos ? `?periodo=${mesPagos}` : ''}`);
  if (!vigente()) return;
  const completos = d.grupos.filter((g) => g.pendiente <= 0).length;
  const sinDatos = d.grupos.reduce((a, g) => a + g.detalle.filter((x) => x.sin_beneficiario && !x.pago).reduce((b, x) => b + x.importe, 0), 0);
  const deAntes = d.grupos.reduce((a, g) => a + g.detalle.filter((x) => x.de_otro_mes && !x.pago).reduce((b, x) => b + x.importe, 0), 0);
  $app.innerHTML = `
    <div class="encabezado"><div><h1>Pagos</h1><p>Lo que hay que abonarle a cada entidad por lo descontado en el mes, con el número de transferencia y el comprobante.</p></div>
      <div class="campo"><label for="pg-mes">Mes</label><input type="month" id="pg-mes" value="${esc(d.mes)}"></div></div>
    <section class="indicadores" aria-label="Resumen de pagos">
      <div class="indicador pactado"><div class="titulo">A abonar</div><div class="valor">${moneda(d.total)}</div><div class="detalle">${d.grupos.length} ${d.grupos.length === 1 ? 'entidad' : 'entidades'}${deAntes ? ` · incluye ${moneda(deAntes)} judiciales sin depositar de meses anteriores` : ''}</div></div>
      <div class="indicador retenido"><div class="titulo">Pagado</div><div class="valor">${moneda(d.pagado)}</div><div class="detalle">${completos} de ${d.grupos.length} completas</div></div>
      <div class="indicador disponible"><div class="titulo">Falta pagar</div><div class="valor">${moneda(d.pendiente)}</div><div class="detalle">${sinDatos ? `${moneda(sinDatos)} no se pueden depositar: falta el beneficiario` : 'Solo lo descontado en este mes'}</div></div>
    </section>
    <section class="tarjeta">
      <h2>Entidades de ${esc(nombreMes(d.mes).toLowerCase())}</h2>
      ${!d.grupos.length ? '<p class="vacio">No hay importes descontados para abonar en este mes.</p>' : `<div class="tabla-contenedor"><table class="tabla-ret tabla-pagos">
        <thead><tr><th>Entidad</th><th class="num">Retenciones</th><th class="num">A abonar</th><th class="num">Falta pagar</th><th>Estado</th><th>N° de transferencia</th><th>Fecha de pago</th><th>Comprobante</th><th></th></tr></thead>
        <tbody>${d.grupos.map((g) => filaPago(g, d.mes)).join('')}</tbody>
        <tfoot><tr><td>Total (${d.grupos.length})</td><td class="num">${d.grupos.reduce((a, g) => a + g.detalle.length, 0)}</td><td class="num">${moneda(d.total)}</td><td class="num">${moneda(d.pendiente)}</td><td colspan="5"></td></tr></tfoot>
      </table></div>`}
    </section>`;

  document.getElementById('pg-mes').addEventListener('change', (ev) => { if (ev.target.value) { mesPagos = ev.target.value; navegar(); } });
  const grupoDe = (id) => d.grupos.find((x) => String(x.entidad_id) === String(id));
  const pagoDe = (id) => d.grupos.flatMap((g) => g.pagos.map((p) => ({ g, p }))).find((x) => String(x.p.id) === String(id));
  $app.querySelectorAll('[data-ver-detalle]').forEach((b) => b.addEventListener('click', () => {
    const fila = $app.querySelector(`tr[data-detalle="${b.dataset.verDetalle}"]`);
    fila.hidden = !fila.hidden;
    $app.querySelectorAll(`[data-ver-detalle="${b.dataset.verDetalle}"]`).forEach((x) => { x.textContent = fila.hidden ? x.dataset.textoVer : 'Ocultar detalle'; });
  }));
  // Selección de personas en las judiciales: va sumando el saldo a pagar.
  $app.querySelectorAll('tr.detalle-pago').forEach((fila) => {
    const g = grupoDe(fila.dataset.detalle);
    if (g.tipo !== 'judicial') return;
    const marcas = [...fila.querySelectorAll('input[data-item]')];
    // Si ya se le pagó a todos no hay barra de selección: no hay nada que conectar.
    if (!fila.querySelector('.suma-seleccion')) return;
    const actualizar = () => {
      const elegidos = marcas.filter((m) => m.checked);
      const suma = elegidos.reduce((a, m) => a + Number(m.dataset.importe), 0);
      fila.querySelector('.suma-seleccion').innerHTML = elegidos.length
        ? `Saldo a pagar: <strong>${moneda(suma)}</strong> · ${elegidos.length} ${elegidos.length === 1 ? 'persona' : 'personas'}` : 'Marcá a quiénes se les deposita.';
      fila.querySelector('[data-pagar-sel]').disabled = !elegidos.length;
      const todas = fila.querySelector('[data-marcar-todas]');
      if (todas) todas.checked = elegidos.length === marcas.length && marcas.length > 0;
    };
    marcas.forEach((m) => m.addEventListener('change', actualizar));
    const todas = fila.querySelector('[data-marcar-todas]');
    if (todas) todas.addEventListener('change', () => { marcas.forEach((m) => { m.checked = todas.checked; }); actualizar(); });
    const marcarMD = fila.querySelector('[data-marcar-md]');
    if (marcarMD) marcarMD.addEventListener('click', () => { marcas.forEach((m) => { m.checked = m.hasAttribute('data-md'); }); actualizar(); });
    const bajarMD = fila.querySelector('[data-descargar-md]');
    if (bajarMD) bajarMD.addEventListener('click', () => dialogoMiDinero(d.mes, marcas));
    const boton = fila.querySelector('[data-pagar-sel]');
    if (boton) boton.addEventListener('click', () => {
      const elegidos = marcas.filter((m) => m.checked);
      const items = elegidos.map((m) => { const [retencion_id, mes_origen] = m.dataset.item.split('|'); return { retencion_id: Number(retencion_id), mes_origen }; });
      dialogoPago(d.mes, g, { items, importe: elegidos.reduce((a, m) => a + Number(m.dataset.importe), 0) });
    });
    actualizar();
  });
  $app.querySelectorAll('[data-pagar]').forEach((b) => b.addEventListener('click', () => dialogoPago(d.mes, grupoDe(b.dataset.pagar))));
  $app.querySelectorAll('[data-adjuntar]').forEach((b) => b.addEventListener('click', () => { const x = pagoDe(b.dataset.adjuntar); dialogoPago(d.mes, x.g, { pago: x.p }); }));
  $app.querySelectorAll('[data-ver-comp]').forEach((b) => b.addEventListener('click', async () => {
    const ventana = window.open('', '_blank');
    try {
      const c = await api(`/api/pagos/${b.dataset.verComp}/comprobante/${b.dataset.n || 0}`);
      const url = URL.createObjectURL(c.blob);
      if (ventana) ventana.location.href = url;
      else { const a = document.createElement('a'); a.href = url; a.download = c.nombre; a.click(); }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { if (ventana) ventana.close(); aviso(e.validacion ? e.message : MENSAJE_FALLA); }
  }));
  $app.querySelectorAll('[data-quitar-comp]').forEach((b) => b.addEventListener('click', async () => {
    const { g, p } = pagoDe(b.dataset.quitarComp);
    const c = comprobantesDe(p)[Number(b.dataset.n)];
    const ok = await confirmar({ titulo: '¿Quitar este comprobante?', boton: 'Quitar comprobante',
      html: `<p><strong>${esc(c.nombre)}</strong> deja de figurar en el pago a ${esc(g.entidad)} (transferencia ${esc(p.transferencia)}). El pago sigue registrado y podés adjuntar el correcto con “+ Agregar otro”.</p>` });
    if (!ok) return;
    try { await api(`/api/pagos/${p.id}/comprobante/${b.dataset.n}`, { metodo: 'DELETE' }); aviso('Comprobante quitado.'); navegar(); }
    catch (e) { aviso(e.validacion ? e.message : MENSAJE_FALLA); }
  }));
  $app.querySelectorAll('[data-anular]').forEach((b) => b.addEventListener('click', async () => {
    const { g, p } = pagoDe(b.dataset.anular);
    const ok = await confirmar({ titulo: `¿Anular el pago a ${g.entidad}?`, boton: 'Anular pago',
      html: `<p>El pago de ${moneda(p.importe)} (transferencia ${esc(p.transferencia)}) vuelve a quedar pendiente. El comprobante sigue guardado en GitHub.</p>` });
    if (!ok) return;
    try { await api(`/api/pagos/${p.id}`, { metodo: 'DELETE' }); aviso('Pago anulado.'); navegar(); }
    catch (e) { aviso(e.validacion ? e.message : MENSAJE_FALLA); }
  }));
}

const esMiDinero = (x) => /^mi\s*dinero$/i.test(String(x.banco || '').trim());

// Pide la fecha de acreditación y baja la planilla para cargar en Mi Dinero.
function dialogoMiDinero(mes, marcas) {
  const elegidas = marcas.filter((m) => m.checked && m.hasAttribute('data-md'));
  const todas = marcas.filter((m) => m.hasAttribute('data-md'));
  const usar = elegidas.length ? elegidas : todas;
  const suma = usar.reduce((a, m) => a + Number(m.dataset.importe), 0);
  const dlg = document.createElement('dialog');
  dlg.className = 'dialogo';
  dlg.innerHTML = `<form class="formulario" id="md-form" novalidate>
    <h2>Archivo para Mi Dinero</h2>
    <p>${usar.length} ${usar.length === 1 ? 'persona' : 'personas'} · <strong>${moneda(suma)}</strong>
      <span class="sec">${elegidas.length ? 'Las marcadas que cobran por Mi Dinero.' : 'Todas las de Mi Dinero que faltan pagar (no marcaste ninguna).'}</span></p>
    <div class="campo"><label for="md-fecha">Fecha de acreditación</label><input type="date" id="md-fecha" value="${hoy()}"></div>
    <p class="ayuda">Después de subirlo a Mi Dinero, registrá el pago de esas personas con el número de transferencia.</p>
    <p class="mensaje error" id="md-error" role="alert" hidden></p>
    <div class="acciones"><button class="boton" type="submit">Descargar</button><button class="boton secundario" type="button" id="md-cancelar">Cancelar</button></div>
  </form>`;
  document.body.appendChild(dlg);
  dlg.querySelector('#md-cancelar').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  dlg.querySelector('#md-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fechaAcred = dlg.querySelector('#md-fecha').value;
    const items = usar.map((m) => m.dataset.item).join(',');
    try {
      await descargarArchivo(`/api/pagos/mi-dinero?${new URLSearchParams({ periodo: mes, fecha: fechaAcred, items })}`, `Mi Dinero retenciones ${mes}.xlsx`);
      dlg.close();
    } catch (e) {
      const err = dlg.querySelector('#md-error'); err.textContent = e.validacion ? e.message : MENSAJE_FALLA; err.hidden = false;
    }
  });
  dlg.showModal();
}

function celdaComprobante(p) {
  const lista = comprobantesDe(p);
  if (!lista.length) return `<button class="boton chico secundario" type="button" data-adjuntar="${p.id}">Adjuntar</button>`;
  const enlaces = lista.map((c, i) => `<span class="comp-item"><button class="enlace" type="button" data-ver-comp="${p.id}" data-n="${i}" title="${esc(c.nombre)}">${lista.length === 1 ? 'Ver comprobante' : `Comprobante ${i + 1}`}</button><button class="quitar-comp" type="button" data-quitar-comp="${p.id}" data-n="${i}" title="Quitar ${esc(c.nombre)}" aria-label="Quitar ${esc(c.nombre)}">×</button></span>`);
  return `<div class="comprobantes">${enlaces.join('')}<button class="enlace mas-comp" type="button" data-adjuntar="${p.id}" title="Adjuntar otro comprobante a este pago">+ Agregar otro</button></div>`;
}

function filaPago(g, mes) {
  const judicial = g.tipo === 'judicial';
  const p = g.pago;
  const estadoTxt = g.pendiente <= 0 ? '<span class="etiqueta-tipo completa">Pagado</span>'
    : g.pagado > 0 ? '<span class="etiqueta-tipo parcial">Pago parcial</span>' : '<span class="etiqueta-tipo a-definir">Pendiente</span>';
  const cambio = !judicial && p && p.importe !== g.importe;
  const textoVer = judicial ? 'Elegir a quién pagar' : 'Ver detalle';
  const principal = `<tr class="${g.pendiente <= 0 ? 'pagado' : ''}">
    <td><strong>${esc(g.entidad)}</strong><span class="sec">${etiquetaTipo(g.tipo)}</span>
      <button class="enlace" type="button" data-ver-detalle="${g.entidad_id}" data-texto-ver="${textoVer}">${judicial ? 'Ocultar detalle' : textoVer}</button></td>
    <td class="num">${g.detalle.length}</td>
    <td class="num">${moneda(g.importe)}${cambio ? `<span class="sec aviso-cambio">Se pagó ${moneda(p.importe)}: cambiaron los descuentos después del pago</span>` : ''}</td>
    <td class="num">${moneda(g.pendiente)}${judicial && g.sin_beneficiario ? `<span class="sec aviso-cambio">${g.sin_beneficiario} sin beneficiario</span>` : ''}</td>
    <td>${estadoTxt}</td>
    ${judicial
      ? `<td colspan="3">${g.pagos.length ? `${g.pagos.length} ${g.pagos.length === 1 ? 'pago registrado' : 'pagos registrados'} este mes (abajo)` : '<span class="sec">Marcá abajo a quiénes se les deposita</span>'}</td><td></td>`
      : `<td>${p ? esc(p.transferencia) : '<span class="sec">—</span>'}</td>
    <td>${p ? `${fecha(p.fecha_pago)}<span class="sec">por ${esc(p.registrado_por || '—')}</span>` : '<span class="sec">—</span>'}</td>
    <td>${p ? celdaComprobante(p) : '<span class="sec">—</span>'}</td>
    <td>${p ? `<button class="boton chico peligro" type="button" data-anular="${p.id}">Anular</button>`
      : `<button class="boton chico" type="button" data-pagar="${g.entidad_id}">Registrar pago</button>`}</td>`}
  </tr>`;
  const pendientesMarcables = g.detalle.filter((x) => !x.pago && !x.sin_beneficiario).length;
  const pendientesMD = g.detalle.filter((x) => !x.pago && !x.sin_beneficiario && esMiDinero(x)).length;
  const detalle = judicial ? `
  <tr class="detalle-pago" data-detalle="${g.entidad_id}"><td colspan="9">
    <table class="mini"><thead><tr>
      <th class="marca">${pendientesMarcables ? '<input type="checkbox" data-marcar-todas title="Marcar todas las que se pueden depositar" aria-label="Marcar todas">' : ''}</th>
      <th>Colaborador</th><th>Mes</th><th>Beneficiario</th><th>Banco / medio</th><th>Cuenta</th><th class="num">Importe</th><th>Estado</th></tr></thead>
    <tbody>${g.detalle.map((x) => `<tr class="${x.pago ? 'pagado' : x.sin_beneficiario ? 'bloqueado' : ''}">
      <td class="marca">${!x.pago && !x.sin_beneficiario ? `<input type="checkbox" data-item="${x.retencion_id}|${esc(x.mes_origen)}" data-importe="${x.importe}"${esMiDinero(x) ? ' data-md' : ''} aria-label="Pagar a ${esc(x.colaborador)}">` : ''}</td>
      <td>${esc(x.colaborador)}<span class="sec">CI ${esc(cedula(x.cedula))}</span></td>
      <td>${esc(mesCorto(x.mes_origen))}${x.de_otro_mes ? `<span class="etiqueta-tipo de-antes">de ${esc(nombreMes(x.mes_origen).split(' ')[0].toLowerCase())}</span>` : ''}</td>
      <td>${x.sin_beneficiario ? '<span class="etiqueta-tipo a-definir">A completar</span>' : `${esc(x.beneficiario)}${x.beneficiario_doc ? `<span class="sec">Doc. ${esc(x.beneficiario_doc)}</span>` : ''}`}</td>
      <td>${esc(x.banco)}</td><td>${esc(x.cuenta)}</td>
      <td class="num">${moneda(x.importe)}</td>
      <td>${x.pago ? `<span class="etiqueta-tipo completa">Pagado</span><span class="sec">Transf. ${esc(x.pago.transferencia)} · ${fecha(x.pago.fecha_pago)}${x.pago.mes !== mes ? ` (en ${esc(nombreMes(x.pago.mes).toLowerCase())})` : ''}</span>`
        : x.sin_beneficiario ? '<span class="sec aviso-cambio">No se puede depositar: falta el beneficiario. Completalo en Retenciones recibidas.</span>' : '<span class="sec">Sin pagar</span>'}</td>
    </tr>`).join('')}</tbody></table>
    ${pendientesMarcables ? `<div class="barra-seleccion"><span class="suma-seleccion"></span>${pendientesMD ? `<span class="acciones-md"><button class="boton chico secundario" type="button" data-marcar-md>Marcar las de Mi Dinero (${pendientesMD})</button>
      <button class="boton chico secundario" type="button" data-descargar-md>Descargar archivo Mi Dinero</button></span>` : ''}
      <button class="boton" type="button" data-pagar-sel disabled>Registrar pago de las marcadas</button></div>` : ''}
    ${g.pagos.length ? `<h3 class="pagos-titulo">Pagos registrados este mes</h3><table class="mini"><thead><tr><th>N° de transferencia</th><th>Fecha</th><th class="num">Personas</th><th class="num">Importe</th><th>Comprobante</th><th></th></tr></thead>
      <tbody>${g.pagos.map((p) => `<tr><td>${esc(p.transferencia)}</td><td>${fecha(p.fecha_pago)}<span class="sec">por ${esc(p.registrado_por || '—')}</span></td>
        <td class="num">${(p.items || []).length || p.retenciones || ''}</td><td class="num">${moneda(p.importe)}</td><td>${celdaComprobante(p)}</td>
        <td><button class="boton chico peligro" type="button" data-anular="${p.id}">Anular</button></td></tr>`).join('')}</tbody></table>` : ''}
  </td></tr>` : `
  <tr class="detalle-pago" data-detalle="${g.entidad_id}" hidden><td colspan="9">
    <table class="mini"><thead><tr><th>Colaborador</th><th>Período</th><th class="num">Importe</th></tr></thead>
    <tbody>${g.detalle.map((x) => `<tr><td>${esc(x.colaborador)}<span class="sec">CI ${esc(cedula(x.cedula))}</span></td><td>${esc(mesCorto(x.periodo))}</td>
      <td class="num">${moneda(x.importe)}</td></tr>`).join('')}</tbody></table>
  </td></tr>`;
  return principal + detalle;
}

function dialogoPago(mes, g, { pago = null, items = null, importe = null } = {}) {
  const soloComprobante = Boolean(pago);
  const monto = soloComprobante ? pago.importe : importe ?? g.importe;
  const dlg = document.createElement('dialog');
  dlg.className = 'dialogo';
  dlg.innerHTML = `<form id="pg-form" class="formulario" novalidate>
    <h2>${soloComprobante ? 'Adjuntar comprobantes' : 'Registrar pago'}</h2>
    ${soloComprobante && comprobantesDe(pago).length ? `<p class="sec">Ya tiene ${comprobantesDe(pago).length === 1 ? '1 comprobante' : `${comprobantesDe(pago).length} comprobantes`}. Los que elijas se suman, no se reemplaza ninguno.</p>` : ''}
    <p><strong>${esc(g.entidad)}</strong> · ${esc(nombreMes(mes).toLowerCase())} · ${moneda(monto)}${items ? ` · ${items.length} ${items.length === 1 ? 'persona' : 'personas'}` : ''}</p>
    ${soloComprobante ? '' : `
    <div class="campo"><label for="pg-transf">N° de transferencia <span class="obligatorio">*</span></label><input id="pg-transf" maxlength="60" autocomplete="off"></div>
    <div class="campo"><label for="pg-fecha">Fecha de pago <span class="obligatorio">*</span></label><input type="date" id="pg-fecha" value="${hoy()}"></div>`}
    <div class="campo"><label for="pg-archivo">Comprobantes${soloComprobante ? ' <span class="obligatorio">*</span>' : ' (opcional)'}</label>
      <input type="file" id="pg-archivo" accept="application/pdf,image/png,image/jpeg,image/webp" multiple>
      <span class="ayuda">Podés elegir varios archivos a la vez (PDF o foto, hasta 10 MB cada uno). Se guardan en el repositorio privado de GitHub.</span>
      <ul class="lista-archivos" id="pg-lista" hidden></ul></div>
    <p class="mensaje error" id="pg-error" role="alert" hidden></p>
    <div class="acciones"><button class="boton" type="submit" id="pg-guardar">Guardar</button><button class="boton secundario" type="button" id="pg-cancelar">Cancelar</button></div>
  </form>`;
  document.body.appendChild(dlg);
  const form = dlg.querySelector('#pg-form');
  const error = dlg.querySelector('#pg-error');
  dlg.querySelector('#pg-cancelar').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  const inputArchivo = form.querySelector('#pg-archivo'); const listaArch = form.querySelector('#pg-lista');
  inputArchivo.addEventListener('change', () => {
    const fs = [...inputArchivo.files];
    listaArch.hidden = fs.length < 2;
    listaArch.innerHTML = fs.map((f) => `<li>${esc(f.name)}</li>`).join('');
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    error.hidden = true;
    const boton = form.querySelector('#pg-guardar');
    boton.disabled = true; boton.textContent = 'Guardando…';
    try {
      const archivos = await archivosComprobante(inputArchivo);
      if (soloComprobante) {
        if (!archivos.length) throw errorLocal('Elegí el archivo del comprobante.');
        await api(`/api/pagos/${pago.id}/comprobante`, { metodo: 'POST', cuerpo: { archivos } });
      } else {
        const transferencia = form.querySelector('#pg-transf').value.trim();
        if (!transferencia) throw errorLocal('Ingresá el número de transferencia.');
        await api('/api/pagos', { metodo: 'POST', cuerpo: { mes, entidad_id: g.entidad_id, transferencia, fecha_pago: form.querySelector('#pg-fecha').value, archivos, ...(items ? { items } : {}) } });
      }
      dlg.close();
      aviso(soloComprobante ? (archivos.length === 1 ? 'Comprobante adjuntado.' : `${archivos.length} comprobantes adjuntados.`) : `Pago a ${g.entidad} registrado.`);
      navegar();
    } catch (e) {
      error.textContent = e.validacion || e.local ? e.message : MENSAJE_FALLA; error.hidden = false;
      boton.disabled = false; boton.textContent = 'Guardar';
    }
  });
  dlg.showModal();
  form.querySelector(soloComprobante ? '#pg-archivo' : '#pg-transf').focus();
}

// ── Reportes ──

const filtrosRep = { periodo: null, q: '', tipo: '', tipo_descuento: '', empresa_id: '', agrupar: 'beneficiario', pestana: 'planilla' };
const filtrosHist = { q: '', usuario: '', tipo: '', desde: '', hasta: '' };
const filtrosConst = { colaborador_id: '', desde: '', hasta: '' };

async function vistaReportes(params, vigente) {
  const cat = await api('/api/catalogos');
  if (!vigente()) return;
  // Arranca en el mes de trabajo; los meses cerrados se ven eligiéndolos.
  if (filtrosRep.periodo === null) filtrosRep.periodo = cat.mes_trabajo;
  if (params && params.get('pestana')) filtrosRep.pestana = params.get('pestana');
  if (!puedeVerPestana(filtrosRep.pestana)) filtrosRep.pestana = ['planilla', 'entidades'].find(puedeVerPestana);
  if (params && params.get('colaborador')) { filtrosConst.colaborador_id = params.get('colaborador'); history.replaceState(null, '', '#/reportes'); }
  $app.innerHTML = `
    <div class="encabezado"><div><h1>Reportes</h1><p>Filtrá, revisá en pantalla y descargá en Excel o CSV.</p></div></div>
    <section class="tarjeta" id="rp-filtros">
      <h2>Filtros</h2>
      <div class="filtros">
        <div class="campo"><label for="rp-periodo">Mes</label><input type="month" id="rp-periodo" value="${esc(filtrosRep.periodo)}"></div>
        <div class="campo ancho"><label for="rp-q">Buscar</label><input type="search" id="rp-q" placeholder="Nombre, CI, entidad, concepto, beneficiario" value="${esc(filtrosRep.q)}"></div>
        <div class="campo"><label for="rp-tipo">Tipo</label><select id="rp-tipo"><option value="">Todas</option><option value="judicial">Judicial</option><option value="comercial">Comercial</option><option value="otros">Otros descuentos</option></select></div>
        <div class="campo"><label for="rp-tdesc">Tipo de descuento</label><select id="rp-tdesc"><option value="">Todos</option>${cat.tiposDescuento.map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
        <div class="campo"><label for="rp-empresa">Empresa donde se retuvo</label><select id="rp-empresa"><option value="">Todas</option>${cat.empresas.map((e) => `<option value="${e.id}">${esc(e.nombre)}</option>`).join('')}</select></div>
      </div>
      <p class="nota">Si filtrás por tipo de descuento o empresa, “Descontado” y “A abonar” suman solo los descuentos que cumplen ese filtro.</p>
    </section>

    <div class="pestanas" role="tablist">
      ${puedeVerPestana('planilla') ? '<button type="button" role="tab" data-pestana="planilla">Planilla de personas con retenciones</button>' : ''}
      <button type="button" role="tab" data-pestana="entidades">Por entidad acreedora</button>
      <button type="button" role="tab" data-pestana="abonar">A abonar</button>
      <button type="button" role="tab" data-pestana="sin-beneficiario">Sin beneficiario</button>
      <button type="button" role="tab" data-pestana="constancia">Constancia por funcionario</button>
      ${puedeVerPestana('historial') ? '<button type="button" role="tab" data-pestana="historial">Historial de cambios</button>' : ''}
    </div>

    <section class="tarjeta">
      <div class="encabezado" style="margin-bottom:12px">
        <div id="rp-opciones"></div>
        <div class="acciones" id="rp-botones">
          <button class="boton ambar" type="button" id="rp-xlsx">Descargar Excel</button>
          <button class="boton secundario" type="button" id="rp-csv">Descargar CSV</button>
        </div>
      </div>
      <div id="rp-descarga"></div>
      <div id="rp-resultado"><p class="cargando">Cargando…</p></div>
    </section>`;

  document.getElementById('rp-tipo').value = filtrosRep.tipo;
  document.getElementById('rp-tdesc').value = filtrosRep.tipo_descuento;
  document.getElementById('rp-empresa').value = filtrosRep.empresa_id;

  const resultado = document.getElementById('rp-resultado');
  const opciones = document.getElementById('rp-opciones');
  const consulta = () => new URLSearchParams(Object.entries({
    periodo: filtrosRep.periodo, q: filtrosRep.q, tipo: filtrosRep.tipo, tipo_descuento: filtrosRep.tipo_descuento,
    empresa_id: filtrosRep.empresa_id, ...(filtrosRep.pestana === 'abonar' ? { agrupar: filtrosRep.agrupar } : {}),
  }).filter(([, v]) => v));

  const recargar = () => cargarEn(resultado, async () => {
    document.querySelectorAll('.pestanas button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.pestana === filtrosRep.pestana)));
    const propia = ['constancia', 'historial'].includes(filtrosRep.pestana);
    document.getElementById('rp-filtros').hidden = propia;
    document.getElementById('rp-botones').hidden = propia;
    document.getElementById('rp-descarga').innerHTML = '';
    if (filtrosRep.pestana === 'constancia') { await pestanaConstancia(opciones, resultado, cat); return; }
    if (filtrosRep.pestana === 'historial') { await pestanaHistorial(opciones, resultado); return; }
    if (filtrosRep.pestana === 'sin-beneficiario') {
      // Es de todos los meses: los filtros de arriba no aplican.
      document.getElementById('rp-filtros').hidden = true;
      opciones.innerHTML = `<h2>Judiciales sin depositar por falta de beneficiario</h2>
        <p class="nota">Lo que se retuvo y todavía no se pudo pagar porque falta el beneficiario, de todos los meses.
        En Pagos cada mes muestra solo lo suyo: cuando completás el beneficiario, la pagás eligiendo en Pagos el mes en que se retuvo.</p>`;
      const rep = await api('/api/reportes/sin-beneficiario');
      resultado.innerHTML = tablaSinBeneficiario(rep);
      conectarEditarBeneficiario(resultado, rep.filas.map((x) => ({ id: x.retencion_id, colaborador: x.colaborador, entidad: x.entidad, repite: true, beneficiario: 'A completar' })), recargar);
      return;
    }
    if (filtrosRep.pestana === 'planilla') {
      opciones.innerHTML = '<h2>Planilla de personas con retenciones</h2>';
      const filas = await api(`/api/reportes/planilla?${consulta()}`);
      resultado.innerHTML = tablaPlanilla(filas);
    } else if (filtrosRep.pestana === 'entidades') {
      opciones.innerHTML = '<h2>Por entidad acreedora</h2>';
      resultado.innerHTML = tablaPorEntidad(await api(`/api/reportes/entidades?${consulta()}`));
    } else {
      opciones.innerHTML = `<div class="campo"><span class="etiqueta">Agrupar por</span><div class="radio-grupo">
        <label><input type="radio" name="agrupar" value="beneficiario" ${filtrosRep.agrupar === 'beneficiario' ? 'checked' : ''}> Beneficiario</label>
        <label><input type="radio" name="agrupar" value="entidad" ${filtrosRep.agrupar === 'entidad' ? 'checked' : ''}> Entidad</label></div></div>`;
      opciones.querySelectorAll('input[name="agrupar"]').forEach((i) => i.addEventListener('change', () => { filtrosRep.agrupar = i.value; recargar(); }));
      const rep = await api(`/api/reportes/abonar?${consulta()}`);
      resultado.innerHTML = tablaAbonar(rep);
    }
  });

  document.querySelectorAll('.pestanas button').forEach((b) => b.addEventListener('click', () => { filtrosRep.pestana = b.dataset.pestana; recargar(); }));
  conectarFiltros({ periodo: 'rp-periodo', q: 'rp-q', tipo: 'rp-tipo', tipo_descuento: 'rp-tdesc', empresa_id: 'rp-empresa' }, filtrosRep, recargar);

  const zonaDescarga = document.getElementById('rp-descarga');
  const bajar = async (formato) => {
    zonaDescarga.innerHTML = '';
    const ruta = filtrosRep.pestana;
    const qs = consulta();
    qs.set('formato', formato);
    const sinBenef = ruta === 'sin-beneficiario';
    const nombre = `${{ planilla: 'planilla-retenciones', entidades: 'retenciones-por-entidad', abonar: 'a-abonar', 'sin-beneficiario': 'judiciales-sin-beneficiario' }[ruta]}${filtrosRep.periodo && !sinBenef ? '-' + filtrosRep.periodo : ''}.${formato}`;
    try { await descargarArchivo(`/api/reportes/${ruta}?${qs}`, nombre); }
    catch { fallaEnLinea(zonaDescarga, () => bajar(formato)); }
  };
  document.getElementById('rp-xlsx').addEventListener('click', () => bajar('xlsx'));
  document.getElementById('rp-csv').addEventListener('click', () => bajar('csv'));
  recargar();
}

// ── Historial de cambios ──

const consultaHist = () => new URLSearchParams(Object.entries(filtrosHist).filter(([, v]) => v));

async function pestanaHistorial(opciones, resultado) {
  const h = await api(`/api/historial?${consultaHist()}`);
  opciones.innerHTML = `<h2>Historial de cambios</h2>
    <p class="nota">Quién cargó, editó o borró cada cosa y cuándo, solo de esta empresa.</p>
    <div class="filtros" style="margin-top:10px">
      <div class="campo"><label for="hi-usuario">Usuario</label><select id="hi-usuario"><option value="">Todos</option>${h.usuarios.map((u) => `<option>${esc(u)}</option>`).join('')}</select></div>
      <div class="campo"><label for="hi-tipo">Qué hizo</label><select id="hi-tipo"><option value="">Todo</option>${Object.entries(h.tipos || {}).map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`).join('')}</select></div>
      <div class="campo"><label for="hi-desde">Desde</label><input type="date" id="hi-desde" value="${esc(filtrosHist.desde)}"></div>
      <div class="campo"><label for="hi-hasta">Hasta</label><input type="date" id="hi-hasta" value="${esc(filtrosHist.hasta)}"></div>
      <div class="campo ancho"><label for="hi-q">Buscar</label><input type="search" id="hi-q" placeholder="Nombre, CI, acción, fecha" value="${esc(filtrosHist.q)}"></div>
    </div>
    <div class="acciones" style="margin-top:10px"><button class="boton secundario" type="button" id="hi-excel">Descargar Excel</button></div>`;
  const recargar = async () => { resultado.innerHTML = tablaHistorial(await api(`/api/historial?${consultaHist()}`)); };
  [['hi-usuario', 'usuario'], ['hi-tipo', 'tipo'], ['hi-desde', 'desde'], ['hi-hasta', 'hasta']].forEach(([id, campo]) => {
    const el = document.getElementById(id);
    el.value = filtrosHist[campo];
    el.addEventListener('change', () => { filtrosHist[campo] = el.value; recargar(); });
  });
  let espera;
  document.getElementById('hi-q').addEventListener('input', (ev) => {
    clearTimeout(espera);
    espera = setTimeout(() => { filtrosHist.q = ev.target.value; recargar(); }, 250);
  });
  document.getElementById('hi-excel').addEventListener('click', async (ev) => {
    const b = ev.currentTarget; b.disabled = true;
    try { await descargarArchivo(`/api/historial/excel?${consultaHist()}`, `Historial de cambios ${empresaSistemaActual.nombre || ''} ${new Date().toISOString().slice(0, 10)}.xlsx`.replace(/\s+/g, ' ')); }
    catch (e) { aviso(e.validacion ? e.message : MENSAJE_FALLA); }
    finally { b.disabled = false; }
  });
  resultado.innerHTML = tablaHistorial(h);
}

const quienHizo = (x) => `${esc(x.usuario || x.correo || '—')}${x.correo && x.correo !== String(x.usuario || '').toLowerCase() ? `<span class="sec">${esc(x.correo)}</span>` : ''}`;
const ETIQUETA_CAMBIO = { alta: 'completa', edicion: 'mensual', borrado: 'a-definir', descuento: 'arrastre', pago: 'arrastre', otro: '' };

function filasCambios(h, vacio) {
  if (!h.filas.length) return `<div class="tabla-contenedor"><p class="vacio">${esc(vacio)}</p></div>`;
  return `<div class="tabla-contenedor"><table>
    <thead><tr><th>Fecha y hora</th><th>Quién</th><th>Qué hizo</th><th>Detalle</th></tr></thead>
    <tbody>${h.filas.map((x) => `<tr><td>${esc(fecha(x.fecha))}<span class="sec">${esc(x.fecha.slice(11, 16))}</span></td><td>${quienHizo(x)}</td><td><span class="etiqueta-tipo ${ETIQUETA_CAMBIO[x.tipo] || ''}">${esc(x.accion)}</span></td><td>${esc(x.detalle)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

function tablaHistorial(h) {
  return `${filasCambios(h, 'Todavía no hay cambios anotados con estos filtros. Cada alta, edición, descuento, borrado o cierre queda registrado acá con el usuario que lo hizo.')}${h.total > h.filas.length ? `<p class="nota">Se muestran los últimos ${h.filas.length} de ${h.total}. Usá los filtros para encontrar uno en particular, o bajá el Excel para verlos todos.</p>` : ''}`;
}

// ── Constancia por funcionario ──

async function pestanaConstancia(opciones, resultado, cat) {
  opciones.innerHTML = '<h2>Constancia por funcionario</h2>';
  const col = cat.colaboradores.find((c) => String(c.id) === String(filtrosConst.colaborador_id));
  resultado.innerHTML = `
    <form class="formulario form-ancho" id="form-constancia" novalidate>
      <div class="campo buscador" style="grid-column: span 2"><label for="co-colab-q">Funcionario <span class="obligatorio">*</span></label>
        <input id="co-colab-q" autocomplete="off" spellcheck="false" placeholder="Escribí la cédula o el nombre" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="co-colab-lista">
        <input type="hidden" id="co-colab">
        <ul class="sugerencias" id="co-colab-lista" role="listbox" hidden></ul></div>
      <div class="campo"><label for="co-desde">Desde</label><input type="month" id="co-desde" value="${esc(filtrosConst.desde)}"></div>
      <div class="campo"><label for="co-hasta">Hasta</label><input type="month" id="co-hasta" value="${esc(filtrosConst.hasta)}"></div>
      <p class="nota">Si dejás los meses vacíos, sale todo lo retenido a esa persona.</p>
      <div class="zona-mensaje"></div>
      <div class="acciones"><button class="boton" type="submit">Ver constancia</button>
        <button class="boton ambar" type="button" id="co-imprimir" hidden>Imprimir o guardar en PDF</button></div>
    </form>
    <div id="co-vista"></div>`;
  const form = document.getElementById('form-constancia');
  const buscador = conectarBuscadorColaborador(document.getElementById('co-colab-q'), document.getElementById('co-colab'), document.getElementById('co-colab-lista'), cat.colaboradores);
  if (col) { document.getElementById('co-colab').value = col.id; document.getElementById('co-colab-q').value = `${col.nombre} · CI ${cedula(col.cedula)}`; }
  const vista = document.getElementById('co-vista');
  const imprimir = document.getElementById('co-imprimir');
  const zona = form.querySelector('.zona-mensaje');
  const mostrar = async () => {
    zona.innerHTML = '';
    filtrosConst.colaborador_id = document.getElementById('co-colab').value;
    filtrosConst.desde = document.getElementById('co-desde').value;
    filtrosConst.hasta = document.getElementById('co-hasta').value;
    if (!filtrosConst.colaborador_id) { zona.innerHTML = '<div class="mensaje error">Buscá el funcionario por cédula o nombre y elegilo de la lista.</div>'; return; }
    try {
      const c = await api(`/api/constancia?${new URLSearchParams(Object.entries(filtrosConst).filter(([, v]) => v))}`);
      vista.innerHTML = '<iframe class="vista-constancia" title="Vista de la constancia"></iframe>';
      const marco = vista.querySelector('iframe');
      marco.srcdoc = htmlConstancia(c);
      marco.addEventListener('load', () => { marco.style.height = `${marco.contentDocument.documentElement.scrollHeight + 20}px`; });
      imprimir.hidden = false;
      imprimir.onclick = () => { marco.contentWindow.focus(); marco.contentWindow.print(); };
    } catch (e) {
      zona.innerHTML = `<div class="mensaje error">${esc(e.validacion ? e.message : MENSAJE_FALLA)}</div>`;
    }
  };
  form.addEventListener('submit', (ev) => { ev.preventDefault(); mostrar(); });
  if (col) mostrar();
  return buscador;
}

function htmlConstancia(c) {
  const letras = document.querySelector('.marca .logo-letras')?.src || '';
  const hoja = document.querySelector('.marca .logo-hoja')?.src || '';
  const rango = c.desde || c.hasta
    ? `${c.desde ? `desde ${nombreMes(c.desde).toLowerCase()}` : ''}${c.desde && c.hasta ? ' ' : ''}${c.hasta ? `hasta ${nombreMes(c.hasta).toLowerCase()}` : ''}`
    : 'todo el período registrado';
  const regla = (r) => (r.sin_tope ? `${textoPct(r)} · sin tope` : r.importe_total == null ? (r.regla || 'A definir') : moneda(r.importe_total));
  const bloques = c.retenciones.map((r) => `
    <section class="ret">
      <div class="ret-cab"><strong>${esc(r.entidad)}</strong> · ${esc(tipoTxt[r.tipo] || '')} · ${esc(nombreMes(r.periodo))}</div>
      <div class="ret-datos">
        ${r.concepto ? `<span>Concepto: ${esc(r.concepto)}</span>` : ''}${r.expediente ? `<span>Expediente / Juzgado: ${esc(r.expediente)}</span>` : ''}
        ${r.beneficiario ? `<span>Beneficiario: ${esc(r.beneficiario)}${r.beneficiario_doc ? ` (CI ${esc(cedula(r.beneficiario_doc))})` : ''}</span>` : ''}
        <span>Retención: ${esc(regla(r))}</span>
      </div>
      ${r.descuentos_rango.length ? `<table><thead><tr><th>Fecha</th><th>Tipo</th><th>Empresa</th><th class="num">Importe</th></tr></thead><tbody>
        ${r.descuentos_rango.map((d) => `<tr><td>${esc(fecha(d.fecha))}</td><td>${esc(d.tipo)}</td><td>${esc(d.empresa)}</td><td class="num">${moneda(d.importe)}</td></tr>`).join('')}
        <tr class="sub"><td colspan="3">Subtotal</td><td class="num">${moneda(r.total_rango)}</td></tr></tbody></table>`
        : '<p class="nada">Sin descuentos en el período.</p>'}
    </section>`).join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Constancia de retenciones - ${esc(c.colaborador.nombre)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, Helvetica, sans-serif; color: #222; font-size: 12px; margin: 0; padding: 24px; background: #fff; }
    .cab { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #9abb0d; padding-bottom: 12px; margin-bottom: 18px; }
    .logo { position: relative; width: 150px; height: 66px; }
    .logo img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
    .cab .titulo { text-align: right; }
    h1 { font-size: 18px; margin: 0 0 4px; }
    .persona { background: #f3f5ee; border-radius: 6px; padding: 10px 12px; margin-bottom: 16px; line-height: 1.6; }
    .ret { border: 1px solid #ddd; border-radius: 6px; padding: 10px 12px; margin-bottom: 12px; page-break-inside: avoid; }
    .ret-cab { font-size: 13px; margin-bottom: 6px; }
    .ret-datos span { display: block; color: #444; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid #eee; }
    th { background: #f3f5ee; font-size: 11px; }
    .num { text-align: right; }
    tr.sub td { font-weight: bold; border-top: 1px solid #ccc; }
    .nada { color: #777; margin: 6px 0 0; }
    .total { font-size: 15px; font-weight: bold; text-align: right; margin: 16px 0 36px; padding: 10px 12px; border-top: 2px solid #222; }
    .firma { margin-top: 48px; display: flex; justify-content: space-between; gap: 40px; }
    .firma div { flex: 1; border-top: 1px solid #555; padding-top: 4px; text-align: center; color: #555; }
    .pie { margin-top: 24px; color: #777; font-size: 10px; }
  </style></head><body>
  <div class="cab"><div class="logo">${letras ? `<img src="${esc(letras)}" alt="QGLH">` : ''}${hoja ? `<img src="${esc(hoja)}" alt="">` : '<strong>QGLH</strong>'}</div>
    <div class="titulo"><h1>Constancia de retenciones</h1><div>Emitida el ${esc(fecha(c.emitido))}</div></div></div>
  <div class="persona"><strong>Funcionario:</strong> ${esc(c.colaborador.nombre)}<br><strong>Cédula:</strong> ${esc(cedula(c.colaborador.cedula))}<br><strong>Período:</strong> ${esc(rango)}</div>
  ${bloques || '<p class="nada">No hay retenciones ni descuentos para esta persona en el período elegido.</p>'}
  <div class="total">Total retenido en el período: ${moneda(c.total)}</div>
  <div class="firma"><div>Firma</div><div>Aclaración</div></div>
  <p class="pie">Constancia emitida por ${esc(c.usuario || 'QGLH')} con el Sistema de Control de Retenciones de QGLH.</p>
  </body></html>`;
}

function tablaPlanilla(filas) {
  if (!filas.length) return '<div class="tabla-contenedor"><p class="vacio">No hay retenciones con estos filtros.</p></div>';
  const suma = (k) => filas.reduce((a, x) => a + (x[k] || 0), 0);
  return `<div class="tabla-contenedor"><table>
    <thead><tr><th>Período</th><th>CI</th><th>Colaborador</th><th>Entidad</th><th>Concepto</th><th>Expediente</th><th>Beneficiario</th>
      <th class="num">Total</th><th class="num">Descontado</th><th class="num">Falta descontar</th><th>Retenido en</th></tr></thead>
    <tbody>${filas.map((r) => `<tr>
      <td>${esc(mesCorto(r.periodo))}${r.arrastre ? '<span class="sec">saldo que pasa</span>' : ''}</td><td>${esc(cedula(r.cedula))}</td><td>${esc(r.colaborador)}</td>
      <td>${esc(r.entidad)}<span class="sec">${etiquetaTipo(r.tipo)}</span></td>
      <td>${esc(r.concepto)}</td><td>${esc(r.expediente)}</td><td>${esc(r.beneficiario || '')}${detalleBeneficiario(r) ? `<span class="sec">${detalleBeneficiario(r)}</span>` : ''}</td>
      <td class="num">${celdaTotal(r)}</td><td class="num">${moneda(r.descontado)}</td>
      <td class="num">${celdaFalta(r)}</td>
      <td>${esc(r.empresas) || '<span class="sec">—</span>'}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="7">Total (${filas.length} retenciones)</td><td class="num">${moneda(suma('importe_total'))}</td>
      <td class="num">${moneda(suma('descontado'))}</td><td class="num">${moneda(suma('pendiente'))}</td><td></td></tr></tfoot>
  </table></div>`;
}

function tablaPorEntidad(rep) {
  if (!rep.grupos.length) return '<div class="tabla-contenedor"><p class="vacio">No hay retenciones con estos filtros.</p></div>';
  const para = (x) => (x.para_descontar == null ? etiquetaRegla(x) || '<span class="sec">A definir</span>' : `${moneda(x.para_descontar)}${x.regla ? `<span class="sec">${etiquetaRegla(x)}</span>` : ''}`);
  return `<div class="tabla-contenedor"><table>
    <thead><tr><th>Cédula</th><th>Nombre y apellido</th><th class="num">Para descontar</th><th class="num">Descontado</th><th class="num">Falta</th>
      <th>Beneficiario</th><th>Banco / medio</th><th>N° de cuenta</th></tr></thead>
    <tbody>${rep.grupos.map((g) => `
      <tr class="grupo"><td colspan="8">${esc(g.entidad)} · ${tipoTxt[g.tipo] || ''}</td></tr>
      ${g.filas.map((x) => `<tr>
        <td>${esc(cedula(x.cedula))}</td>
        <td>${esc(x.colaborador)}${x.arrastre ? `<span class="sec">Saldo de ${esc(mesCorto(x.periodo))}</span>` : ''}</td>
        <td class="num">${para(x)}</td>
        <td class="num">${moneda(x.descontado)}</td>
        <td class="num">${x.falta == null ? '<span class="sec">—</span>' : moneda(x.falta)}</td>
        <td>${x.beneficiario ? `${x.beneficiario === 'A completar' ? '<span class="etiqueta-tipo a-definir">A completar</span>' : esc(x.beneficiario)}${x.beneficiario_doc ? `<span class="sec">CI ${esc(cedula(x.beneficiario_doc))}</span>` : ''}` : '<span class="sec">—</span>'}</td>
        <td>${esc(x.banco) || '<span class="sec">—</span>'}</td>
        <td>${esc(x.cuenta) || '<span class="sec">—</span>'}</td></tr>`).join('')}
      <tr class="subtotal"><td colspan="2">Subtotal ${esc(g.entidad)} (${g.filas.length} ${g.filas.length === 1 ? 'funcionario' : 'funcionarios'})</td>
        <td class="num">${moneda(g.para_descontar)}</td><td class="num">${moneda(g.descontado)}</td><td class="num">${moneda(g.falta)}</td><td colspan="3"></td></tr>`).join('')}
    </tbody>
    <tfoot><tr><td colspan="2">Total</td><td class="num">${moneda(rep.para_descontar)}</td><td class="num">${moneda(rep.descontado)}</td><td class="num">${moneda(rep.falta)}</td><td colspan="3"></td></tr></tfoot>
  </table></div>`;
}

function tablaSinBeneficiario(rep) {
  if (!rep.filas.length) return '<div class="tabla-contenedor"><p class="vacio">No hay judiciales pendientes por falta de beneficiario.</p></div>';
  return `<div class="tabla-contenedor"><table>
    <thead><tr><th>Mes retenido</th><th>Cédula</th><th>Nombre y apellido</th><th>Entidad</th><th>Concepto / Expediente</th><th class="num">Retenido sin depositar</th><th>Beneficiario</th></tr></thead>
    <tbody>${rep.filas.map((x) => `<tr>
      <td>${esc(nombreMes(x.mes_origen))}</td>
      <td>${esc(cedula(x.cedula))}</td>
      <td>${esc(x.colaborador)}${x.regla ? `<span class="sec">${esc(x.regla)}</span>` : ''}</td>
      <td>${esc(x.entidad)}</td>
      <td>${esc(x.concepto || x.expediente) || '<span class="sec">—</span>'}</td>
      <td class="num">${moneda(x.importe)}</td>
      <td><span class="etiqueta-tipo a-definir">A completar</span> <button class="enlace" type="button" data-benef="${x.retencion_id}">Completar</button></td></tr>`).join('')}
    </tbody>
    <tfoot><tr><td colspan="5">Total (${rep.filas.length} ${rep.filas.length === 1 ? 'retención' : 'retenciones'})</td><td class="num">${moneda(rep.total)}</td><td></td></tr></tfoot>
  </table></div>`;
}

function tablaAbonar(rep) {
  if (!rep.grupos.length) return '<div class="tabla-contenedor"><p class="vacio">No hay importes retenidos para abonar con estos filtros.</p></div>';
  const porEntidad = rep.agrupar === 'entidad';
  return `<div class="tabla-contenedor"><table>
    <thead><tr><th>Colaborador</th><th>${porEntidad ? 'Beneficiario' : 'Entidad'}</th><th>Concepto</th><th>Expediente</th><th>Período</th><th class="num">A abonar</th></tr></thead>
    <tbody>${rep.grupos.map((g) => `
      <tr class="grupo"><td colspan="6">${esc(g.grupo)} · ${esc(g.tipo.split(' / ').map((t) => tipoTxt[t] || t).join(' / '))}${!porEntidad && detalleBeneficiario(g.detalle[0]) ? `<span class="sec">${detalleBeneficiario(g.detalle[0])}</span>` : ''}</td></tr>
      ${g.detalle.map((x) => `<tr>
        <td>${esc(x.colaborador)}<span class="sec">CI ${esc(cedula(x.cedula))}</span></td>
        <td>${esc(porEntidad ? (x.beneficiario || '—') : x.entidad)}</td>
        <td>${esc(x.concepto)}</td><td>${esc(x.expediente)}</td><td>${esc(mesCorto(x.periodo))}</td>
        <td class="num">${moneda(x.descontado)}</td></tr>`).join('')}
      <tr class="subtotal"><td colspan="5">Subtotal ${esc(g.grupo)} (${g.ordenes} ${g.ordenes === 1 ? 'orden' : 'órdenes'})</td><td class="num">${moneda(g.abonar)}</td></tr>`).join('')}
    </tbody>
    <tfoot><tr><td colspan="5">Total a abonar</td><td class="num">${moneda(rep.total)}</td></tr></tfoot>
  </table></div>`;
}

// ── Altas simples: empresas, colaboradores y entidades ──

async function vistaAlta({ titulo, descripcion, ruta, campos, columnas, vacio, exito, borrable, soloAdmin }, vigente) {
  const sinPermiso = Boolean(soloAdmin) && LOCAL && !permisosActuales.admin;
  if (sinPermiso) borrable = null;
  const filas = await api(ruta);
  if (!vigente()) return;
  $app.innerHTML = `
    <div class="encabezado"><div><h1>${titulo}</h1><p>${descripcion}</p></div></div>
    <div class="columnas">
      ${sinPermiso ? `<section class="tarjeta">
        <h2>Solo lectura</h2>
        <p>Podés ver el listado, pero solo el administrador puede agregar o borrar.</p>
        <p class="sec">Si sos el administrador, ingresá tu clave en <a href="#/cuenta">Mi cuenta → Administrador</a>.</p>
      </section>` : `<section class="tarjeta">
        <h2>Nuevo registro</h2>
        <form class="formulario" id="form-alta" novalidate>
          ${campos.map((c) => c.html).join('')}
          <div class="zona-mensaje"></div>
          <div class="acciones"><button class="boton" type="submit">Guardar</button></div>
        </form>
      </section>`}
      <section class="tarjeta"><h2>Listado</h2><div id="lista-alta"></div></section>
    </div>`;

  const lista = document.getElementById('lista-alta');
  const pintar = (datos) => {
    lista.innerHTML = datos.length
      ? `<div class="tabla-contenedor"><table><thead><tr>${columnas.map((c) => `<th class="${c.num ? 'num' : ''}">${c.titulo}</th>`).join('')}${borrable ? '<th></th>' : ''}</tr></thead>
         <tbody>${datos.map((f) => `<tr>${columnas.map((c) => `<td class="${c.num ? 'num' : ''}">${c.valor(f)}</td>`).join('')}${borrable ? `<td>${borrable(f)
           ? `<button class="boton chico peligro" type="button" data-borrar="${f.id}" data-nombre="${esc(f.nombre)}">Eliminar</button>`
           : '<span class="sec" title="Tiene descuentos registrados">No se puede borrar</span>'}</td>` : ''}</tr>`).join('')}</tbody></table></div>`
      : `<div class="tabla-contenedor"><p class="vacio">${vacio}</p></div>`;
    lista.querySelectorAll('[data-borrar]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(`¿Eliminar “${b.dataset.nombre}”?`)) return;
      try { await api(`${ruta}/${b.dataset.borrar}`, { metodo: 'DELETE' }); aviso('Eliminada.'); await cargarEn(lista, async () => pintar(await api(ruta))); }
      catch (e) { if (e.validacion) aviso(e.message); else fallaEnLinea(lista, async () => pintar(await api(ruta))); }
    }));
  };
  pintar(filas);
  if (sinPermiso) return;

  const form = document.getElementById('form-alta');
  manejarEnvio(form, {
    enviar: async () => {
      const cuerpo = {};
      for (const c of campos) {
        const v = c.leer(form);
        if (!v) throw errorLocal(`Falta completar: ${c.nombre}.`);
        cuerpo[c.clave] = v;
      }
      await api(ruta, { metodo: 'POST', cuerpo });
    },
    alTerminar: async () => {
      aviso(exito);
      form.reset();
      form.querySelector('input, select').focus();
      await cargarEn(lista, async () => pintar(await api(ruta)));
    },
  });
}

function vistaEmpresas(_p, vigente) {
  return vistaAlta({
  titulo: 'Empresas',
  descripcion: 'Empresas del grupo donde se retiene a los colaboradores.',
  ruta: '/api/empresas',
  soloAdmin: true,
  borrable: (f) => f.descuentos === 0,
  campos: [{ clave: 'nombre', nombre: 'nombre', html: '<div class="campo"><label for="a-nombre">Nombre <span class="obligatorio">*</span></label><input id="a-nombre" maxlength="200" placeholder="Ej.: Sucursal Oeste"></div>', leer: (f) => f.querySelector('#a-nombre').value.trim() }],
  columnas: [
    { titulo: 'Empresa', valor: (f) => esc(f.nombre) },
    { titulo: 'Descuentos', num: true, valor: (f) => f.descuentos },
    { titulo: 'Total retenido', num: true, valor: (f) => moneda(f.retenido) },
  ],
  vacio: 'Todavía no hay empresas.',
  exito: 'Empresa guardada.',
}, vigente);
}

function vistaColaboradores(_p, vigente) {
  return vistaAlta({
  titulo: 'Colaboradores',
  descripcion: 'Personas a las que se les aplican retenciones. La cédula no se puede repetir.',
  ruta: '/api/colaboradores',
  campos: [
    { clave: 'cedula', nombre: 'cédula', html: '<div class="campo"><label for="a-ci">Cédula <span class="obligatorio">*</span></label><input id="a-ci" inputmode="numeric" maxlength="12" placeholder="12345672"><span class="ayuda">Solo números, con el dígito verificador al final.</span></div>', leer: (f) => f.querySelector('#a-ci').value.trim() },
    { clave: 'nombre', nombre: 'nombre', html: '<div class="campo"><label for="a-nombre">Nombre completo <span class="obligatorio">*</span></label><input id="a-nombre" maxlength="200"></div>', leer: (f) => f.querySelector('#a-nombre').value.trim() },
  ],
  columnas: [
    { titulo: 'Cédula', valor: (f) => esc(cedula(f.cedula)) },
    { titulo: 'Nombre', valor: (f) => esc(f.nombre) },
    { titulo: 'Retenciones', num: true, valor: (f) => f.retenciones },
    { titulo: 'Total', num: true, valor: (f) => moneda(f.total) },
    { titulo: 'Falta descontar', num: true, valor: (f) => moneda(f.total - f.descontado) },
  ],
  vacio: 'Todavía no hay colaboradores.',
  exito: 'Colaborador guardado.',
}, vigente);
}

function vistaEntidades(_p, vigente) {
  return vistaAlta({
  titulo: 'Entidades acreedoras',
  descripcion: 'Quienes envían las retenciones: juzgados, cooperativas, comercios, etc.',
  ruta: '/api/entidades',
  soloAdmin: true,
  campos: [
    { clave: 'nombre', nombre: 'nombre', html: '<div class="campo"><label for="a-nombre">Nombre <span class="obligatorio">*</span></label><input id="a-nombre" maxlength="200"></div>', leer: (f) => f.querySelector('#a-nombre').value.trim() },
    { clave: 'tipo', nombre: 'tipo', html: '<div class="campo"><label for="a-tipo">Tipo <span class="obligatorio">*</span></label><select id="a-tipo"><option value="">Elegí…</option><option value="judicial">Judicial</option><option value="comercial">Comercial</option><option value="otros">Otros descuentos</option></select></div>', leer: (f) => f.querySelector('#a-tipo').value },
  ],
  columnas: [
    { titulo: 'Entidad', valor: (f) => esc(f.nombre) },
    { titulo: 'Tipo', valor: (f) => etiquetaTipo(f.tipo) },
    { titulo: 'Retenciones', num: true, valor: (f) => f.retenciones },
  ],
  vacio: 'Todavía no hay entidades.',
  exito: 'Entidad guardada.',
}, vigente);
}

// ── Respaldo (solo en la versión de archivo único) ──

function diasDesde(fechaHora) {
  if (!fechaHora) return null;
  const t = Date.parse(fechaHora.replace(' ', 'T'));
  return Number.isNaN(t) ? null : Math.floor((Date.now() - t) / 86400000);
}

async function avisoRespaldo() {
  if (!LOCAL || !puedeVer('respaldo')) return '';
  let info;
  try { info = await api('/api/datos'); } catch { return ''; }
  if (info.nube && info.nube.estado !== 'apagado') return ''; // ya se guarda solo en GitHub
  const hayCambios = info.modificado && (!info.ultimoRespaldo || info.modificado > info.ultimoRespaldo);
  const dias = diasDesde(info.ultimoRespaldo);
  if (info.ejemplos && !info.ultimoRespaldo) {
    return `<div class="falla-en-linea" style="margin-bottom:18px"><span>Estás viendo datos de ejemplo. Cuando quieras cargar los reales, entrá a <strong>Respaldo</strong> y tocá “Empezar de cero”.</span>
      <a class="boton chico ambar" href="#/respaldo">Ir a Respaldo</a></div>`;
  }
  if (!hayCambios || (dias !== null && dias < 7)) return '';
  return `<div class="falla-en-linea" style="margin-bottom:18px"><span>${dias === null ? 'Todavía no descargaste ningún respaldo.' : `Hace ${dias} días que no descargás un respaldo.`} Los datos viven solo en este navegador.</span>
    <a class="boton chico ambar" href="#/respaldo">Descargar respaldo</a></div>`;
}

// Mi cuenta: lo que cada persona necesita aunque no sea Admin (contraseña, clave de administrador y GitHub).
async function vistaCuenta(_params, vigente) {
  if (puedeVer('respaldo')) { location.replace('#/respaldo'); return; }
  const info = await api('/api/datos');
  if (!vigente()) return;
  $app.innerHTML = `
    <div class="encabezado"><div><h1>Mi cuenta</h1>
      <p>Tu contraseña de este navegador${info.nube.estado === 'apagado' ? ' y la conexión con GitHub' : ''}. Si sos el administrador, acá ingresás tu clave.</p></div></div>
    ${info.nube.estado === 'apagado' ? seccionGithub(info.nube) : ''}
    ${seccionContrasena()}
    ${seccionAdmin()}`;
  if (info.nube.estado === 'apagado') conectarSeccionGithub(info.nube);
  conectarSeccionContrasena();
  conectarSeccionAdmin();
}

async function vistaRespaldo(_params, vigente) {
  const info = await api('/api/datos');
  if (!vigente()) return;
  const c = info.cantidades;
  const dias = diasDesde(info.ultimoRespaldo);
  $app.innerHTML = `
    <div class="encabezado"><div><h1>Respaldo de los datos${empresaSistemaActual.nombre ? ` de ${esc(empresaSistemaActual.nombre)}` : ''}</h1>
      <p>Todo lo que cargás se guarda automáticamente en este navegador${info.nube.estado !== 'apagado' ? ' y en tu repositorio privado de GitHub' : ', en esta computadora'}.</p></div></div>
    ${seccionGithub(info.nube)}
    ${seccionAdmin()}
    <div id="sec-accesos"></div>
    ${seccionCopiarEmpresa()}
    ${seccionPerfiles()}
    ${seccionContrasena()}
    ${!tienePerfil('admin') ? '' : `<section class="tarjeta" id="sec-respaldo-auto" style="margin-bottom:20px">
      <h2>Respaldo automático</h2>
      <p>Todos los lunes de madrugada se guarda <strong>sola</strong> una copia de los datos de SHI y de AGLH en GitHub. No tenés que hacer nada. Si alguna vez algo sale mal, desde acá podés descargar o recuperar la copia de una semana.</p>
      <div id="lista-respaldo-auto"><p class="nota">Buscando las copias…</p></div>
    </section>
    <div class="columnas">
      <section class="tarjeta">
        <h2>Descargar respaldo</h2>
        <p>Guarda un archivo con <strong>todos</strong> los datos. Hacelo seguido (por ejemplo, al terminar cada quincena) y guardá el archivo en un pendrive, en la nube o en tu correo.</p>
        <p class="nota">Último respaldo: <strong>${info.ultimoRespaldo ? `${fecha(info.ultimoRespaldo)}${dias ? ` (hace ${dias} ${dias === 1 ? 'día' : 'días'})` : ' (hoy)'}` : 'nunca'}</strong></p>
        <div class="acciones" style="margin-top:12px"><button class="boton ambar" type="button" id="bajar-respaldo">Descargar respaldo</button></div>
        <div id="zona-respaldo" style="margin-top:12px"></div>
      </section>
      <section class="tarjeta">
        <h2>Lo que hay guardado</h2>
        <div class="tabla-contenedor"><table><tbody>
          <tr><td>Retenciones</td><td class="num">${c.retenciones}</td></tr>
          <tr><td>Descuentos</td><td class="num">${c.descuentos}</td></tr>
          <tr><td>Colaboradores</td><td class="num">${c.colaboradores}</td></tr>
          <tr><td>Entidades</td><td class="num">${c.entidades}</td></tr>
          <tr><td>Empresas</td><td class="num">${c.empresas}</td></tr>
        </tbody></table></div>
        <p class="nota">Importante: si borrás los datos de navegación (“cookies y datos de sitios”) o usás otra computadora u otro navegador, no vas a ver estos datos. Para eso está el respaldo.</p>
      </section>
    </div>
    <div class="columnas" style="margin-top:20px">
      <section class="tarjeta">
        <h2>Recuperar un respaldo</h2>
        <p>Elegí un archivo de respaldo descargado antes. <strong>Reemplaza</strong> todos los datos actuales por los del archivo. También sirve para pasar los datos a otra computadora.</p>
        <div class="campo"><label for="archivo-respaldo">Archivo de respaldo (.json)</label><input type="file" id="archivo-respaldo" accept=".json,application/json"></div>
        <div id="zona-recuperar" style="margin-top:12px"></div>
      </section>
      <section class="tarjeta">
        <h2>Importar retenciones</h2>
        <p>Agrega las retenciones de un archivo de importación (.json) preparado a partir de tu planilla. <strong>No borra nada</strong>: crea los colaboradores y entidades que falten, y si una retención ya estaba cargada no la repite.</p>
        <div class="campo"><label for="archivo-importar">Archivo de importación (.json)</label><input type="file" id="archivo-importar" accept=".json,application/json"></div>
        <div id="zona-importar" style="margin-top:12px"></div>
      </section>
    </div>
    <div class="columnas" style="margin-top:20px">
      <section class="tarjeta">
        <h2>Empezar de cero</h2>
        <p>Borra <strong>todos</strong> los datos (incluidos los de ejemplo) para empezar a cargar los reales. ${info.ejemplos ? 'Ahora mismo estás viendo datos de ejemplo.' : 'Antes conviene descargar un respaldo.'}</p>
        <div class="acciones"><button class="boton peligro" type="button" id="borrar-todo">Borrar todo y empezar de cero</button></div>
      </section>
    </div>`}`;

  conectarSeccionGithub(info.nube);
  conectarSeccionContrasena();
  conectarSeccionAdmin();
  conectarSeccionPerfiles();
  conectarSeccionAccesos(vigente);
  conectarSeccionCopiarEmpresa();
  if (!tienePerfil('admin')) return;

  cargarRespaldosAuto(vigente);
  const zona = document.getElementById('zona-respaldo');
  const bajar = async () => {
    zona.innerHTML = '';
    try {
      const blob = await window.backendLocal.exportarRespaldo();
      const d = new Date();
      const dos = (n) => String(n).padStart(2, '0');
      guardarBlob(blob, `respaldo-retenciones-${(empresaSistemaActual.nombre || '').toLowerCase()}${empresaSistemaActual.nombre ? '-' : ''}${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}_${dos(d.getHours())}-${dos(d.getMinutes())}.json`);
      aviso('Respaldo descargado. Buscalo en la carpeta Descargas.');
      setTimeout(navegar, 800);
    } catch (e) { console.error(e); fallaEnLinea(zona, bajar); }
  };
  document.getElementById('bajar-respaldo').addEventListener('click', bajar);

  const zonaRec = document.getElementById('zona-recuperar');
  document.getElementById('archivo-respaldo').addEventListener('change', async (ev) => {
    const archivo = ev.target.files[0];
    if (!archivo) return;
    zonaRec.innerHTML = '';
    if (!confirm(`¿Reemplazar todos los datos actuales por los del archivo “${archivo.name}”?`)) { ev.target.value = ''; return; }
    try {
      const info2 = await window.backendLocal.importarRespaldo(await archivo.text());
      aviso(`Respaldo recuperado: ${info2.cantidades.retenciones} retenciones y ${info2.cantidades.descuentos} descuentos.`);
      navegar();
    } catch (e) {
      ev.target.value = '';
      if (e instanceof window.backendLocal.ErrorValidacion) zonaRec.innerHTML = `<div class="mensaje error">${esc(e.message)} No se cambió nada.</div>`;
      else { console.error(e); zonaRec.innerHTML = `<div class="mensaje error">${MENSAJE_FALLA}</div>`; }
    }
  });

  const zonaImp = document.getElementById('zona-importar');
  document.getElementById('archivo-importar').addEventListener('change', async (ev) => {
    const archivo = ev.target.files[0];
    if (!archivo) return;
    if (info.ejemplos && !confirm('Ahora hay datos de ejemplo. Al importar se quitan y quedan solo los datos reales del archivo. ¿Continuar?')) { ev.target.value = ''; return; }
    zonaImp.innerHTML = '<p class="nota">Importando…</p>';
    try {
      let datos;
      try { datos = JSON.parse(await archivo.text()); } catch { throw new window.backendLocal.ErrorValidacion('El archivo no es una importación de retenciones.'); }
      const r = await api('/api/importar', { metodo: 'POST', cuerpo: datos });
      const soloColab = !Array.isArray(datos.retenciones);
      aviso(`Importación lista: ${soloColab ? `${r.colaboradores} colaboradores nuevos${r.colaboradoresYa ? ` (${r.colaboradoresYa} ya estaban cargados)` : ''}` : `${r.retenciones} retenciones nuevas`}${r.repetidas ? ` (${r.repetidas} ya estaban cargadas)` : ''}${r.mensualesNuevas ? `; ${r.mensualesNuevas} quedaron como mensuales` : ''}${r.beneficiarios ? `; se completaron ${r.beneficiarios} beneficiarios` : ''}${r.empresas ? `; ${r.empresas} empresas nuevas` : ''}.`);
      navegar();
    } catch (e) {
      ev.target.value = '';
      const msg = e instanceof window.backendLocal.ErrorValidacion || e.validacion ? e.message : MENSAJE_FALLA;
      zonaImp.innerHTML = `<div class="mensaje error">${esc(msg)} No se cambió nada.</div>`;
    }
  });

  document.getElementById('borrar-todo').addEventListener('click', async () => {
    if (!confirm('¿Borrar TODOS los datos? Esto no se puede deshacer (salvo que tengas un respaldo).')) return;
    if (!info.ejemplos && !confirm('Confirmá de nuevo: se borran todas las retenciones, descuentos, colaboradores, entidades y empresas.')) return;
    try { await window.backendLocal.borrarTodo(); aviso('Listo: el sistema quedó vacío.'); location.hash = '#/panel'; }
    catch (e) { console.error(e); aviso(MENSAJE_FALLA); }
  });
}

// Lista de las copias semanales que guarda Vercel (las últimas 8; el resto se ve con “Ver todas”).
async function cargarRespaldosAuto(vigente, todas = false) {
  const caja = document.getElementById('lista-respaldo-auto');
  if (!caja) return;
  let r;
  try { r = await window.backendLocal.listarRespaldosAuto(); }
  catch (e) { console.error(e); if (vigente()) caja.innerHTML = `<div class="mensaje error">No se pudo ver la lista de copias: ${esc(e.message || MENSAJE_FALLA)}</div>`; return; }
  if (!vigente()) return;
  if (!r.conectado) { caja.innerHTML = '<p class="nota">Para que funcione, esta computadora tiene que estar conectada a GitHub (más arriba).</p>'; return; }
  if (!r.copias.length) { caja.innerHTML = '<p class="nota">Todavía no hay copias guardadas. La primera se hace el próximo lunes.</p>'; return; }
  const dias = diasDesde(`${r.copias[0].fecha} 06:00:00`);
  const atrasado = dias !== null && dias > 8;
  const visibles = todas ? r.copias : r.copias.slice(0, 8);
  const nombreDia = (f) => new Date(`${f}T12:00:00`).toLocaleDateString('es-UY', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  caja.innerHTML = `
    <div class="${atrasado ? 'mensaje error' : 'mensaje ok'}" style="margin:12px 0">${atrasado
      ? `La última copia es del ${fecha(r.copias[0].fecha)} (hace ${dias} días). Avisale a quien te ayuda con el sistema.`
      : `Última copia: <strong>${esc(nombreDia(r.copias[0].fecha))}</strong>. Hay ${r.copias.length} ${r.copias.length === 1 ? 'copia guardada' : 'copias guardadas'}.`}</div>
    <div class="tabla-contenedor"><table>
      <thead><tr><th>Semana del</th><th class="num">Tamaño</th><th></th></tr></thead>
      <tbody>${visibles.map((x) => `<tr class="fila-respaldo-auto">
        <td>${esc(nombreDia(x.fecha))}</td>
        <td class="num">${Math.max(1, Math.round(x.tamano / 1024))} KB</td>
        <td><div class="acciones" style="justify-content:flex-end;margin:0">
          <button class="boton chico secundario" type="button" data-bajar-auto="${esc(x.fecha)}">Descargar</button>
          <button class="boton chico peligro" type="button" data-recuperar-auto="${esc(x.fecha)}">Recuperar</button>
        </div></td></tr>`).join('')}</tbody>
    </table></div>
    <style>.fila-respaldo-auto td{vertical-align:middle}</style>
    ${!todas && r.copias.length > visibles.length ? '<div class="acciones" style="margin-top:10px"><button class="boton chico secundario" type="button" id="ver-todas-auto">Ver todas</button></div>' : ''}
    <div id="zona-respaldo-auto" style="margin-top:12px"></div>`;
  const zonaAuto = document.getElementById('zona-respaldo-auto');
  const mostrarError = (e) => {
    if (e instanceof window.backendLocal.ErrorValidacion) zonaAuto.innerHTML = `<div class="mensaje error">${esc(e.message)} No se cambió nada.</div>`;
    else { console.error(e); zonaAuto.innerHTML = `<div class="mensaje error">${MENSAJE_FALLA}</div>`; }
  };
  const verTodas = document.getElementById('ver-todas-auto');
  if (verTodas) verTodas.addEventListener('click', () => cargarRespaldosAuto(vigente, true));
  caja.querySelectorAll('[data-bajar-auto]').forEach((b) => b.addEventListener('click', async () => {
    zonaAuto.innerHTML = '';
    try {
      const blob = await window.backendLocal.descargarRespaldoAuto(b.dataset.bajarAuto);
      guardarBlob(blob, `respaldo-retenciones-${(empresaSistemaActual.nombre || 'shi').toLowerCase()}-semana-${b.dataset.bajarAuto}.json`);
      aviso('Copia descargada. Buscala en la carpeta Descargas.');
    } catch (e) { mostrarError(e); }
  }));
  caja.querySelectorAll('[data-recuperar-auto]').forEach((b) => b.addEventListener('click', async () => {
    const f = b.dataset.recuperarAuto;
    zonaAuto.innerHTML = '';
    if (!confirm(`¿Volver los datos${empresaSistemaActual.nombre ? ` de ${empresaSistemaActual.nombre}` : ''} a como estaban el ${fecha(f)}? Se reemplaza todo lo actual por esa copia (lo cargado después se pierde).`)) return;
    if (!confirm('Confirmá de nuevo: esto cambia los datos para todos los que usan el sistema.')) return;
    try {
      const info2 = await window.backendLocal.recuperarRespaldoAuto(f);
      aviso(`Copia del ${fecha(f)} recuperada: ${info2.cantidades.retenciones} retenciones y ${info2.cantidades.descuentos} descuentos.`);
      navegar();
    } catch (e) { mostrarError(e); }
  }));
}

function seccionGithub(n) {
  if (n.estado !== 'apagado') {
    const txt = n.estado === 'ok' ? 'Todo guardado en GitHub.' : n.estado === 'subiendo' ? 'Guardando en GitHub…' : `No se pudo guardar en GitHub: ${esc(n.mensaje)} Tus datos están a salvo en este navegador y se suben solos cuando vuelva la conexión.`;
    return `<section class="tarjeta">
      <h2>Guardado en GitHub</h2>
      <p>Cada cambio se guarda solo en el repositorio privado <a href="https://github.com/${esc(n.repo)}" target="_blank" rel="noopener"><strong>${esc(n.repo)}</strong></a>, con su historial de versiones. Desde otra computadora, conectá el mismo repositorio y vas a ver los mismos datos.</p>
      <div class="${n.estado === 'error' ? 'mensaje error' : 'mensaje ok'}" style="margin:12px 0">${txt}</div>
      <div class="acciones"><button class="boton" type="button" id="nube-ahora">Guardar ahora</button>
        <button class="boton peligro" type="button" id="nube-desconectar">Desconectar de esta computadora</button></div>
      <h3 style="margin-top:20px">Cambiar la clave de GitHub</h3>
      <p class="nota">Si generaste una clave nueva (por ejemplo para dársela a tus compañeros, o porque venció), pegala acá. Tus datos no cambian.</p>
      <form class="formulario" id="form-clave-nube" novalidate>
        <div class="campo"><label for="nube-token-nuevo">Clave nueva (token)</label><input id="nube-token-nuevo" type="password" autocomplete="off" placeholder="github_pat_…"></div>
        <div class="zona-mensaje"></div>
        <div class="acciones"><button class="boton secundario" type="submit">Cambiar clave</button></div>
      </form>
      <details class="compartir" style="margin-top:16px"><summary><strong>¿Cómo trabajan tus compañeros con los mismos datos?</strong></summary>
        <ol class="pasos">
          <li>Cada compañero abre la página en su computadora y crea <strong>su propio</strong> usuario y contraseña (la contraseña de cada uno no se comparte).</li>
          <li>En esa misma pantalla, en “¿Ya usás el sistema en otra computadora?”, pega la <strong>clave de GitHub</strong> que le pasaste. Se traen todos los datos.</li>
          <li>Desde ahí, lo que carga cualquiera se guarda en GitHub y los demás lo ven al abrir la página.</li>
        </ol>
        <p class="nota">Si querés sacarle el acceso a alguien, generá una clave nueva en GitHub, borrá la vieja y pegá la nueva acá (y en la computadora de quienes sigan trabajando).</p>
      </details>
    </section>`;
  }
  return `<section class="tarjeta">
    <h2>Guardar en GitHub (recomendado)</h2>
    <p>Así los datos quedan guardados en un repositorio <strong>privado</strong> de tu cuenta, con historial, y los podés abrir desde cualquier computadora. Se hace una sola vez:</p>
    <ol class="pasos">
      <li>Creá un repositorio <strong>privado</strong>: entrá a <a href="https://github.com/new" target="_blank" rel="noopener">github.com/new</a>, nombre <strong>sistema-retenciones-datos</strong>, marcá <strong>Private</strong> y tocá <strong>Create repository</strong>.</li>
      <li>Creá la clave: entrá a <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">esta página de GitHub</a>. Poné un nombre (por ejemplo “Retenciones”) y en <strong>Expiration</strong> elegí el plazo más largo. En <strong>Repository access</strong> elegí <strong>Only select repositories</strong> → <em>sistema-retenciones-datos</em>. En <strong>Permissions</strong> → <strong>Repository permissions</strong> → <strong>Contents</strong> elegí <strong>Read and write</strong>. Tocá <strong>Generate token</strong> y copiá la clave (empieza con <code>github_pat_</code>).</li>
      <li>Pegala acá abajo y tocá <strong>Conectar</strong>.</li>
    </ol>
    <form class="formulario" id="form-nube" novalidate>
      <div class="fila">
        <div class="campo"><label for="nube-repo">Repositorio privado</label><input id="nube-repo" value="brunoperez1988/sistema-retenciones-datos" autocomplete="off"></div>
        <div class="campo"><label for="nube-token">Clave de GitHub (token)</label><input id="nube-token" type="password" autocomplete="off" placeholder="github_pat_…"></div>
      </div>
      <p class="nota">La clave queda guardada solo en este navegador. Tratala como una contraseña: no la compartas.</p>
      <div class="zona-mensaje"></div>
      <div class="acciones"><button class="boton" type="submit">Conectar</button></div>
    </form>
  </section>`;
}

function conectarSeccionGithub(n) {
  if (n.estado === 'apagado') window.backendLocal.servidor().then((s) => {
    const campo = document.getElementById('nube-token');
    if (!s || !s.github || !campo) return;
    campo.placeholder = 'No hace falta: dejalo vacío';
    const nota = campo.closest('form').querySelector('.nota');
    if (nota) nota.textContent = 'En la versión web la clave de GitHub ya está guardada en el servidor: dejá el campo vacío y tocá Conectar.';
  });
  if (n.estado !== 'apagado') {
    document.getElementById('nube-ahora').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      const r = await window.backendLocal.guardarEnNubeAhora().catch(() => null);
      aviso(r && r.estado === 'ok' ? 'Guardado en GitHub.' : 'No se pudo guardar en GitHub. Tus datos están a salvo en este navegador.');
      navegar();
    });
    const formClave = document.getElementById('form-clave-nube');
    formClave.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const zona = formClave.querySelector('.zona-mensaje');
      zona.innerHTML = '<p class="nota">Probando la clave con GitHub…</p>';
      try {
        await window.backendLocal.cambiarClaveNube(formClave.querySelector('#nube-token-nuevo').value);
        aviso('Listo: la clave nueva quedó guardada en esta computadora.');
        navegar();
      } catch (e) {
        zona.innerHTML = `<div class="mensaje error">${esc(e.message || 'No se pudo cambiar la clave.')}</div>`;
      }
    });
    document.getElementById('nube-desconectar').addEventListener('click', () => {
      if (!confirm('¿Desconectar GitHub en esta computadora? Los datos que ya están en GitHub no se borran.')) return;
      window.backendLocal.desconectarNube();
      navegar();
    });
    return;
  }
  const form = document.getElementById('form-nube');
  const zona = form.querySelector('.zona-mensaje');
  const conectar = async (modo) => {
    zona.innerHTML = '<p class="nota">Conectando con GitHub…</p>';
    try {
      const r = await window.backendLocal.conectarNube(form.querySelector('#nube-repo').value, form.querySelector('#nube-token').value, modo);
      if (r.pregunta) {
        zona.innerHTML = `<div class="falla-en-linea" style="display:block">
          <p style="margin:0 0 10px">En ese repositorio ya hay datos guardados (${r.empresas} empresas, ${r.retenciones} retenciones y ${r.descuentos} descuentos${r.modificado ? `, último cambio ${fecha(r.modificado)}` : ''}). ¿Cuáles querés usar?</p>
          <div class="acciones"><button class="boton" type="button" data-modo="traer">Usar los de GitHub</button>
            <button class="boton secundario" type="button" data-modo="subir">Reemplazarlos por los de este navegador</button></div></div>`;
        zona.querySelectorAll('[data-modo]').forEach((b) => b.addEventListener('click', () => {
          if (b.dataset.modo === 'subir' && !confirm('Esto BORRA los datos que hay en GitHub y los reemplaza por los de este navegador. ¿Seguro?')) return;
          conectar(b.dataset.modo);
        }));
        return;
      }
      aviso('Listo: los datos se guardan en GitHub.');
      navegar();
    } catch (e) {
      zona.innerHTML = `<div class="mensaje error">${esc(e.message || 'No se pudo conectar con GitHub.')}</div>`;
    }
  };
  form.addEventListener('submit', (ev) => { ev.preventDefault(); conectar(); });
}

// ── Usuario y contraseña (versión de archivo único) ──

function usuarioSesion() { return LOCAL ? window.backendLocal.cuenta().usuario : ''; }

function cerrarSesion() {
  window.backendLocal.salir();
  location.hash = '#/panel';
  location.reload();
}

function pantallaAcceso(c) {
  const crear = !c.existe;
  $app.innerHTML = `
    <section class="acceso tarjeta">
      <span class="logo-anim acceso-logo" role="img" aria-label="QGLH · Servicios Humanos Integrales"><img class="logo-letras" src="${esc(document.querySelector('.marca .logo-letras')?.src || '')}" alt=""><img class="logo-hoja" src="${esc(document.querySelector('.marca .logo-hoja')?.src || '')}" alt=""></span>
      <h1>${crear ? 'Creá tu usuario' : 'Ingresar'}</h1>
      <p>${crear
        ? 'Elegí un usuario y una contraseña. Con la contraseña se cifran los datos guardados en esta computadora: sin ella nadie los puede leer. <strong>Anotala en un lugar seguro.</strong>'
        : 'Ingresá con tu usuario y contraseña para ver las retenciones.'}</p>
      <form class="formulario" id="form-acceso" novalidate>
        <div class="campo"><label for="ac-usuario">Usuario</label><input id="ac-usuario" autocomplete="username" value="${esc(c.usuario)}" autocapitalize="off" spellcheck="false">${crear ? '<span class="ayuda">Puede ser tu correo o un nombre sin espacios ni tildes.</span>' : ''}</div>
        <div class="campo"><label for="ac-clave">Contraseña</label><input id="ac-clave" type="password" autocomplete="${crear ? 'new-password' : 'current-password'}"></div>
        ${crear ? '<div class="campo"><label for="ac-clave2">Repetí la contraseña</label><input id="ac-clave2" type="password" autocomplete="new-password"></div>' : ''}
        ${crear ? `<details class="traer-github"${c.usuario ? '' : ' open'}><summary>¿Ya usás el sistema en otra computadora? Traé tus datos de GitHub</summary>
          <div class="campo"><label for="ac-token">Clave de GitHub (token)</label><input id="ac-token" type="password" autocomplete="off" placeholder="github_pat_…"><span class="ayuda">Es la misma clave que pegaste en Respaldo → Guardar en GitHub. Si no la tenés, en <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">GitHub</a> tocá la clave “Retenciones” y luego <strong>Regenerate token</strong>. Dejalo vacío si empezás de cero.</span></div>
        </details>` : ''}
        <div class="zona-mensaje"></div>
        <div class="acciones"><button class="boton" type="submit">${crear ? 'Crear usuario y entrar' : 'Ingresar'}</button></div>
      </form>
      ${crear ? '' : '<p class="nota" style="margin-top:16px"><button type="button" class="enlace" id="olvide">Olvidé mi contraseña</button></p>'}
    </section>`;
  const form = document.getElementById('form-acceso');
  (c.usuario ? form.querySelector('#ac-clave') : form.querySelector('#ac-usuario')).focus();
  // En la web, la clave de GitHub está en el servidor: los datos se traen solos.
  let traerDelServidor = false;
  if (crear) window.backendLocal.servidor().then((s) => {
    if (!s || !s.github) return;
    traerDelServidor = true;
    const det = form.querySelector('.traer-github');
    if (det) det.outerHTML = '<p class="nota">Al crear tu usuario se traen solos los datos de la empresa.</p>';
  });
  const zona = form.querySelector('.zona-mensaje');
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const boton = form.querySelector('button[type="submit"]');
    boton.disabled = true;
    zona.innerHTML = '<p class="nota">Verificando…</p>';
    try {
      const u = form.querySelector('#ac-usuario').value;
      const k = form.querySelector('#ac-clave').value;
      if (crear) {
        const token = (form.querySelector('#ac-token')?.value || '').trim();
        await window.backendLocal.crearCuenta(u, k, form.querySelector('#ac-clave2').value);
        if (token || traerDelServidor) {
          zona.innerHTML = '<p class="nota">Trayendo tus datos de GitHub…</p>';
          try {
            await window.backendLocal.conectarNube('brunoperez1988/sistema-retenciones-datos', token, 'traer');
            aviso('Listo: se trajeron tus datos de GitHub y se siguen guardando ahí.');
          } catch (e2) {
            if (!e2.sinEmpresa) aviso(`El usuario se creó, pero no se pudieron traer los datos: ${String(e2.message || 'revisá la clave').replace(/\.$/, '')}. Probá de nuevo en Respaldo → Guardar en GitHub.`);
          }
        }
      } else await window.backendLocal.ingresar(u, k);
      navegar();
    } catch (e) {
      zona.innerHTML = `<div class="mensaje error" role="alert">${esc(e instanceof window.backendLocal.ErrorValidacion ? e.message : MENSAJE_FALLA)}</div>`;
      form.querySelector('#ac-clave').value = '';
      boton.disabled = false;
    }
  });
  const olvide = document.getElementById('olvide');
  if (olvide) olvide.addEventListener('click', async () => {
    if (!confirm('Si olvidaste la contraseña, se borran los datos guardados en ESTE navegador y creás un usuario nuevo.\n\nSi los datos están guardados en GitHub, los recuperás desde Respaldo → Guardar en GitHub (vas a necesitar la clave de GitHub; si no la tenés, en GitHub podés tocar "Regenerate token").\n\n¿Continuar?')) return;
    try { await window.backendLocal.olvideContrasena(); } catch (e) { console.error(e); }
    location.reload();
  });
}

function seccionAdmin() {
  const p = permisosActuales;
  const form = (id, campos, boton) => `<form class="formulario" id="${id}" novalidate>${campos}<div class="zona-mensaje"></div><div class="acciones"><button class="boton secundario" type="submit">${boton}</button></div></form>`;
  if (!p.configurado) {
    return `<section class="tarjeta" id="sec-admin"><h2>Administrador</h2>
      <p>Si creás una <strong>clave de administrador</strong>, las solapas <strong>Empresas</strong> y <strong>Entidades</strong> solo se van a ver y modificar en las computadoras donde se ingresó esa clave. Tus compañeros siguen cargando retenciones y descuentos como siempre.</p>
      <p class="nota">Ahora mismo no hay clave: todos ven todo. La clave no se recupera si se olvida, así que anotala.</p>
      ${form('form-admin-crear', `<div class="fila"><div class="campo"><label for="ad-clave">Clave de administrador</label><input id="ad-clave" type="password" autocomplete="new-password"></div>
        <div class="campo"><label for="ad-clave2">Repetí la clave</label><input id="ad-clave2" type="password" autocomplete="new-password"></div></div>`, 'Crear clave y ser administrador')}
    </section>`;
  }
  if (p.admin) {
    return `<section class="tarjeta" id="sec-admin"><h2>Administrador</h2>
      <div class="mensaje ok" style="margin-bottom:12px">En esta computadora sos el administrador: podés agregar y borrar empresas y entidades.</div>
      <details><summary><strong>Cambiar la clave de administrador</strong></summary>
      ${form('form-admin-crear', `<div class="fila"><div class="campo"><label for="ad-clave">Clave nueva</label><input id="ad-clave" type="password" autocomplete="new-password"></div>
        <div class="campo"><label for="ad-clave2">Repetí la clave nueva</label><input id="ad-clave2" type="password" autocomplete="new-password"></div></div>`, 'Cambiar clave')}
      </details>
      <div class="acciones" style="margin-top:12px"><button class="boton secundario" type="button" id="ad-salir">Dejar de ser administrador en esta computadora</button></div>
    </section>`;
  }
  return `<section class="tarjeta" id="sec-admin"><h2>Administrador</h2>
    <p>Empresas y Entidades las podés ver, pero agregar o borrar lo hace el administrador. Si sos el administrador, ingresá la clave para habilitarlo en esta computadora.</p>
    ${form('form-admin-ingresar', '<div class="campo"><label for="ad-clave">Clave de administrador</label><input id="ad-clave" type="password" autocomplete="current-password"></div>', 'Ingresar como administrador')}
    <details style="margin-top:12px"><summary><strong>Olvidé la clave de administrador</strong></summary>
      <p class="nota">Para crear una clave nueva, pegá la clave (token) de GitHub donde se guardan los datos. Si no la tenés, en <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">GitHub</a> tocá la clave “Retenciones” y luego <strong>Regenerate token</strong>. No se borra ningún dato.</p>
      ${form('form-admin-restablecer', `<div class="campo"><label for="ar-token">Clave de GitHub (token)</label><input id="ar-token" type="password" autocomplete="off" placeholder="github_pat_…"></div>
        <div class="fila"><div class="campo"><label for="ar-clave">Clave de administrador nueva</label><input id="ar-clave" type="password" autocomplete="new-password"></div>
        <div class="campo"><label for="ar-clave2">Repetí la clave nueva</label><input id="ar-clave2" type="password" autocomplete="new-password"></div></div>`, 'Crear clave nueva')}
    </details>
  </section>`;
}

function seccionPerfiles() {
  const p = permisosActuales;
  if (!p.configurado || !p.admin) return '';
  return `<section class="tarjeta" id="sec-perfiles"><h2>Usuarios y perfiles</h2>
    <p>Elegí qué solapas ve cada usuario${empresaSistemaActual.disponibles.length > 1 ? ` dentro de <strong>${esc(empresaSistemaActual.nombre)}</strong> (cada empresa tiene sus propios perfiles: para la otra, cambiá de empresa arriba)` : ''}. Todos ven el Panel y la solapa Respaldo (para su contraseña y GitHub).</p>
    <ul class="lista-perfiles">
      <li><strong>Admin:</strong> ve todo.</li>
      <li><strong>Retenciones:</strong> Retenciones recibidas, Descuentos, Reportes, Empresas, Colaboradores y Entidades.</li>
      <li><strong>Descuento:</strong> Descuentos.</li>
      <li><strong>Pago:</strong> Descuentos, Pagos y Reportes.</li>
    </ul>
    <p>Podés marcar <strong>más de un perfil</strong> por usuario: ve las solapas de todos los que tenga marcados, sin necesidad de darle Admin.</p>
    <p class="nota">${p.perfilesActivos ? 'Quien no tenga perfil asignado solo ve el Panel.' : 'Mientras no asignes ningún perfil, todos ven todo, como hasta ahora.'} Quien tiene la clave de administrador siempre ve todo.</p>
    <div id="lista-perfiles"><p class="cargando">Cargando…</p></div>
    <form class="formulario" id="form-perfil-nuevo" novalidate>
      <div class="fila"><div class="campo"><label for="pf-usuario">Usuario</label><input id="pf-usuario" autocomplete="off" spellcheck="false" placeholder="Como lo escribe al entrar"></div>
      <div class="campo"><span class="etiqueta-campo">Perfiles</span><div class="casillas-perfiles" id="pf-perfiles">${Object.entries(PERFILES).map(([k, v]) => `<label class="casilla-perfil"><input type="checkbox" value="${k}"> ${v.nombre}</label>`).join('')}</div></div></div>
      <div class="zona-mensaje"></div>
      <div class="acciones"><button class="boton secundario" type="submit">Asignar perfiles</button></div>
    </form>
  </section>`;
}

// ── Copiar empresas, colaboradores y entidades desde la otra empresa del sistema (solo administrador) ──
function seccionCopiarEmpresa() {
  const e = empresaSistemaActual;
  const otras = e.disponibles.filter((x) => x.id !== e.id);
  if (!otras.length || !tienePerfil('admin')) return '';
  return `<section class="tarjeta" id="sec-copiar-empresa"><h2>Copiar datos de otra empresa</h2>
    <p>Trae a <strong>${esc(e.nombre)}</strong> las <strong>empresas, colaboradores y entidades</strong> de la otra empresa. No copia retenciones, descuentos ni pagos, y no repite lo que ya está cargado (podés usarlo de nuevo más adelante para sumar lo nuevo).</p>
    <div class="acciones">${otras.map((x) => `<button type="button" class="boton secundario" data-copiar-de="${esc(x.id)}">Copiar de ${esc(x.nombre)}</button>`).join('')}</div>
    <div class="zona-mensaje" style="margin-top:12px"></div></section>`;
}
function conectarSeccionCopiarEmpresa() {
  const sec = document.getElementById('sec-copiar-empresa');
  if (!sec) return;
  const zona = sec.querySelector('.zona-mensaje');
  sec.querySelectorAll('[data-copiar-de]').forEach((b) => b.addEventListener('click', async () => {
    const origen = empresaSistemaActual.disponibles.find((x) => x.id === b.dataset.copiarDe);
    if (!(await confirmar({ titulo: `¿Copiar de ${origen.nombre} a ${empresaSistemaActual.nombre}?`, html: `<p>Se agregan a ${esc(empresaSistemaActual.nombre)} las empresas, colaboradores y entidades de ${esc(origen.nombre)} que todavía no estén. En ${esc(origen.nombre)} no se cambia nada.</p>`, boton: 'Sí, copiar' }))) return;
    b.disabled = true;
    zona.innerHTML = '<p class="nota">Copiando…</p>';
    try {
      const r = await window.backendLocal.copiarCatalogos(origen.id);
      const n = (k, uno, varios) => `${r[k]} ${r[k] === 1 ? uno : varios}`;
      zona.innerHTML = `<div class="mensaje ok">Listo: se copiaron ${n('empresas', 'empresa', 'empresas')}, ${n('colaboradores', 'colaborador', 'colaboradores')} y ${n('entidades', 'entidad', 'entidades')} de ${esc(r.origen)}.</div>`;
    } catch (err) {
      zona.innerHTML = `<div class="mensaje error">${esc(err instanceof window.backendLocal.ErrorValidacion ? err.message : MENSAJE_FALLA)}</div>`;
    } finally { b.disabled = false; }
  }));
}

// ── Acceso a empresas (solo el administrador que entra con Google) ──
const EMPRESAS_TXT = { aglh: 'AGLH', shi: 'SHI' };
function conectarSeccionAccesos(vigente) {
  const caja = document.getElementById('sec-accesos');
  if (!caja) return;
  window.backendLocal.servidor().then(async (s) => {
    if (!s || !s.admin || !vigente()) return;
    let datos;
    try { datos = await window.backendLocal.leerAccesos(); } catch (e) {
      if (vigente()) caja.innerHTML = `<section class="tarjeta"><h2>Acceso a empresas</h2><div class="mensaje error">${esc(e.message || MENSAJE_FALLA)}</div></section>`;
      return;
    }
    if (!vigente()) return;
    const marcas = (pref, lista) => Object.entries(EMPRESAS_TXT).map(([k, n]) =>
      `<label class="marca-empresa"><input type="checkbox" data-${pref}="${k}"${lista.includes(k) ? ' checked' : ''}> ${n}</label>`).join('');
    const pintar = () => {
      const filas = Object.entries(datos.usuarios).sort(([a], [b]) => a.localeCompare(b, 'es'));
      caja.innerHTML = `<section class="tarjeta" id="sec-accesos-tarjeta"><h2>Acceso a empresas</h2>
        <p>Elegí a qué empresa puede entrar cada persona (por su correo de Google). Quien entra a las dos elige la empresa arriba, al lado del logo. Lo que ve adentro de cada empresa lo decide su perfil, más abajo.</p>
        <div class="campo"><span class="etiqueta-campo">Las personas que no están en la lista entran a:</span>
          <div class="marcas-empresa" id="acc-defecto">${marcas('defecto', datos.porDefecto)}</div>
          <p class="nota">${datos.porDefecto.length ? '' : 'Ninguna: solo entran las personas de la lista. '}Los administradores (${esc((datos.admins || []).join(', '))}) entran siempre a las dos.</p></div>
        ${filas.length ? `<div class="tabla-contenedor"><table class="mini"><thead><tr><th>Correo</th><th>Empresas</th><th></th></tr></thead><tbody>
          ${filas.map(([correo, lista]) => `<tr data-correo="${esc(correo)}"><td>${esc(correo)}</td><td><div class="marcas-empresa">${marcas('emp', lista)}</div></td>
            <td><button type="button" class="enlace" data-quitar>Quitar</button></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="vacio">Todavía no agregaste a nadie a la lista.</p>'}
        <form class="formulario" id="form-acceso-nuevo" style="margin-top:16px" novalidate>
          <div class="fila"><div class="campo"><label for="acc-correo">Correo</label><input id="acc-correo" type="email" autocomplete="off" spellcheck="false" placeholder="nombre@aglh.com.uy"></div>
          <div class="campo"><span class="etiqueta-campo">Puede entrar a</span><div class="marcas-empresa" id="acc-nuevo">${marcas('nuevo', ['shi'])}</div></div></div>
          <div class="zona-mensaje"></div>
          <div class="acciones"><button class="boton secundario" type="submit">Dar acceso</button></div>
        </form></section>`;
      const zona = caja.querySelector('.zona-mensaje');
      const guardar = async (nuevo, exito) => {
        try { datos = await window.backendLocal.guardarAccesos(nuevo); aviso(exito); pintar(); }
        catch (e) { aviso(e.message || MENSAJE_FALLA); pintar(); }
      };
      caja.querySelectorAll('[data-defecto]').forEach((ch) => ch.addEventListener('change', () => {
        const porDefecto = [...caja.querySelectorAll('[data-defecto]:checked')].map((x) => x.dataset.defecto);
        guardar({ ...datos, porDefecto }, 'Listo: quedó guardado para las personas que no están en la lista.');
      }));
      caja.querySelectorAll('tr[data-correo]').forEach((tr) => {
        const correo = tr.dataset.correo;
        tr.querySelectorAll('[data-emp]').forEach((ch) => ch.addEventListener('change', () => {
          const lista = [...tr.querySelectorAll('[data-emp]:checked')].map((x) => x.dataset.emp);
          guardar({ ...datos, usuarios: { ...datos.usuarios, [correo]: lista } }, lista.length ? `Listo: ${correo} entra a ${lista.map((k) => EMPRESAS_TXT[k]).join(' y ')}.` : `Listo: ${correo} no entra a ninguna empresa.`);
        }));
        tr.querySelector('[data-quitar]').addEventListener('click', async () => {
          if (!(await confirmar({ titulo: `¿Quitar a ${correo} de la lista?`, html: `<p>Va a entrar a lo mismo que las personas que no están en la lista (${datos.porDefecto.length ? datos.porDefecto.map((k) => EMPRESAS_TXT[k]).join(' y ') : 'ninguna empresa'}).</p>`, boton: 'Sí, quitar' }))) return;
          const usuarios = { ...datos.usuarios }; delete usuarios[correo];
          guardar({ ...datos, usuarios }, `Listo: ${correo} salió de la lista.`);
        });
      });
      caja.querySelector('#form-acceso-nuevo').addEventListener('submit', (ev) => {
        ev.preventDefault();
        const correo = caja.querySelector('#acc-correo').value.trim().toLowerCase();
        const lista = [...caja.querySelectorAll('[data-nuevo]:checked')].map((x) => x.dataset.nuevo);
        if (!/^[^\s@]+@[^\s@]+$/.test(correo)) { zona.innerHTML = '<div class="mensaje error">Escribí el correo completo, por ejemplo nombre@aglh.com.uy.</div>'; return; }
        if (!lista.length) { zona.innerHTML = '<div class="mensaje error">Marcá al menos una empresa.</div>'; return; }
        guardar({ ...datos, usuarios: { ...datos.usuarios, [correo]: lista } }, `Listo: ${correo} entra a ${lista.map((k) => EMPRESAS_TXT[k]).join(' y ')}.`);
      });
    };
    pintar();
  });
}

function conectarSeccionPerfiles() {
  const lista = document.getElementById('lista-perfiles');
  if (!lista) return;
  const nombres = (ps) => ps.map((k) => PERFILES[k].nombre).join(', ');
  const listo = (usuario, ps) => (ps.length ? `Listo: ${usuario} quedó con ${ps.length > 1 ? 'los perfiles' : 'el perfil'} ${nombres(ps)}.` : `Listo: ${usuario} quedó sin perfil.`);
  const pintar = (usuarios) => {
    const claves = Object.keys(PERFILES);
    lista.innerHTML = usuarios.length ? `<div class="tabla-contenedor"><table class="mini tabla-perfiles"><thead><tr><th>Usuario</th>${claves.map((k) => `<th class="centro">${PERFILES[k].nombre}</th>`).join('')}</tr></thead><tbody>
      ${usuarios.map((u) => { const ps = u.perfiles || (u.perfil ? [u.perfil] : []); return `<tr data-perfiles-de="${esc(u.usuario)}"><td>${esc(u.usuario)}${ps.length ? '' : ' <span class="nota">(sin perfil)</span>'}</td>${claves.map((k) => `<td class="centro"><input type="checkbox" value="${k}"${ps.includes(k) ? ' checked' : ''} aria-label="${PERFILES[k].nombre} para ${esc(u.usuario)}"></td>`).join('')}</tr>`; }).join('')}
      </tbody></table></div>` : '<p class="vacio">Todavía no hay usuarios. Escribí el nombre abajo.</p>';
    lista.querySelectorAll('[data-perfiles-de]').forEach((fila) => fila.addEventListener('change', async () => {
      const usuario = fila.dataset.perfilesDe;
      const ps = [...fila.querySelectorAll('input:checked')].map((c) => c.value);
      try { await window.backendLocal.asignarPerfil({ usuario, perfiles: ps }); aviso(listo(usuario, ps)); navegar(); }
      catch (e) { aviso(e instanceof window.backendLocal.ErrorValidacion ? e.message : MENSAJE_FALLA); navegar(); }
    }));
  };
  window.backendLocal.usuariosPerfiles().then(pintar).catch(() => { lista.innerHTML = `<div class="mensaje error">${MENSAJE_FALLA}</div>`; });
  const f = document.getElementById('form-perfil-nuevo');
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const zona = f.querySelector('.zona-mensaje');
    const usuario = f.querySelector('#pf-usuario').value.trim();
    const ps = [...f.querySelectorAll('#pf-perfiles input:checked')].map((c) => c.value);
    if (!ps.length) { zona.innerHTML = '<div class="mensaje error">Marcá al menos un perfil.</div>'; return; }
    try { await window.backendLocal.asignarPerfil({ usuario, perfiles: ps }); aviso(listo(usuario, ps)); navegar(); }
    catch (e) { zona.innerHTML = `<div class="mensaje error">${esc(e instanceof window.backendLocal.ErrorValidacion ? e.message : MENSAJE_FALLA)}</div>`; }
  });
}

function conectarSeccionAdmin() {
  const enviar = (id, accion, exito) => {
    const f = document.getElementById(id);
    if (!f) return;
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const zona = f.querySelector('.zona-mensaje');
      try {
        await accion(f);
        aviso(exito);
        navegar();
      } catch (e) {
        zona.innerHTML = `<div class="mensaje error">${esc(e instanceof window.backendLocal.ErrorValidacion ? e.message : MENSAJE_FALLA)}</div>`;
      }
    });
  };
  enviar('form-admin-crear', (f) => window.backendLocal.configurarAdmin({ clave: f.querySelector('#ad-clave').value, clave2: f.querySelector('#ad-clave2').value }),
    'Listo: la clave de administrador quedó guardada. Ahora solo vos podés agregar o borrar empresas y entidades.');
  enviar('form-admin-ingresar', (f) => window.backendLocal.ingresarAdmin({ clave: f.querySelector('#ad-clave').value }), 'Listo: en esta computadora sos el administrador.');
  window.backendLocal.servidor().then((s) => {
    const campo = document.getElementById('ar-token');
    if (!s || !s.admin || !campo) return;
    campo.closest('.campo').outerHTML = `<p class="nota">Ingresaste con ${esc(s.email)}, que es administrador: no hace falta la clave de GitHub.</p>`;
  });
  enviar('form-admin-restablecer', (f) => window.backendLocal.restablecerAdmin({ token: f.querySelector('#ar-token')?.value || '', clave: f.querySelector('#ar-clave').value, clave2: f.querySelector('#ar-clave2').value }),
    'Listo: la clave de administrador nueva quedó guardada y en esta computadora sos el administrador.');
  const salirAd = document.getElementById('ad-salir');
  if (salirAd) salirAd.addEventListener('click', async () => {
    if (!(await confirmar({ titulo: '¿Dejar de ser administrador acá?', html: '<p>En esta computadora vas a poder ver Empresas y Entidades, pero no agregar ni borrar. Podés volver a habilitarlo ingresando la clave.</p>', boton: 'Sí, dejar de ser administrador' }))) return;
    await window.backendLocal.salirAdmin();
    aviso('Listo: en esta computadora ya no sos administrador.');
    navegar();
  });
}

function seccionContrasena() {
  return `<section class="tarjeta">
    <h2>Cambiar contraseña</h2>
    <form class="formulario" id="form-contrasena" novalidate>
      <div class="fila">
        <div class="campo"><label for="cc-actual">Contraseña actual</label><input id="cc-actual" type="password" autocomplete="current-password"></div>
        <div class="campo"><label for="cc-nueva">Contraseña nueva</label><input id="cc-nueva" type="password" autocomplete="new-password"></div>
      </div>
      <div class="campo"><label for="cc-nueva2">Repetí la contraseña nueva</label><input id="cc-nueva2" type="password" autocomplete="new-password"></div>
      <div class="zona-mensaje"></div>
      <div class="acciones"><button class="boton secundario" type="submit">Cambiar contraseña</button></div>
    </form>
  </section>`;
}

function conectarSeccionContrasena() {
  const form = document.getElementById('form-contrasena');
  const zona = form.querySelector('.zona-mensaje');
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    zona.innerHTML = '<p class="nota">Cambiando…</p>';
    try {
      await window.backendLocal.cambiarContrasena(form.querySelector('#cc-actual').value, form.querySelector('#cc-nueva').value, form.querySelector('#cc-nueva2').value);
      form.reset();
      zona.innerHTML = '<div class="mensaje ok">Listo: la contraseña quedó cambiada.</div>';
    } catch (e) {
      zona.innerHTML = `<div class="mensaje error">${esc(e instanceof window.backendLocal.ErrorValidacion ? e.message : MENSAJE_FALLA)}</div>`;
    }
  });
}

navegar();
