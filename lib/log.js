/**
 * Debug visual e trazas de progreso do scraper.
 *
 * Activación (sen tocar código):
 *   bun plataforma_contratacion_do_estado.js ames.json --debug
 *   bun plataforma_contratacion_do_estado.js ames.json debug=true
 *   DEBUG=1 bun plataforma_contratacion_do_estado.js ames.json
 *
 * --visible abre o Chrome cunha ventá real (headless: false).
 * Por defecto vai en headless, pero cun User-Agent sen "HeadlessChrome":
 * o WAF do portal rexeita ese identificador, non o modo sen pantá en si.
 *
 * Ao cargarse, retira estes flags de process.argv para que non se confundan
 * cos argumentos posicionais (concello.json / nome_db).
 */

const T0 = Date.now();

const RE_DEBUG = /^(--?debug|debug=(1|true|si|sí|on))$/i;
const RE_VISIBLE = /^(--?visible|visible=(1|true|si|sí|on)|--headful|headful)$/i;
const RE_TIMEOUT = /^(--?timeout=)(\d+)$/i;

// Sen --timeout explícito: 60 s. Antes era 0 = "sen límite" e o scraper quedaba
// colgado para sempre ao premer un botón que non era accionable.
const TIMEOUT_POR_DEFECTO_MS = 60000;

// sepárase dos flags para poder probalo sen depender de process.argv global
function extraerFlags(argv) {
  const resto = [];
  let debug = false;
  // Por defecto headless. O bloqueo do portal evítase reescribindo o User-Agent (ver lanzarNavegador no driver).
  let visible = false;
  let timeoutMs = null;
  argv.forEach((a, i) => {
    if (i < 2) { resto.push(a); return; }        // "bun" e o script
    if (RE_DEBUG.test(a)) { debug = true; return; }
    if (RE_VISIBLE.test(a)) { visible = true; return; }
    const t = a.match(RE_TIMEOUT);
    if (t) { timeoutMs = Number(t[2]) * 1000; return; }
    resto.push(a);
  });
  return { resto, debug, visible, timeoutMs };
}

const envDebug = /^(1|true|on|si|sí)$/i.test(String(process.env.DEBUG || ''));
const flags = extraerFlags(process.argv);
process.argv = flags.resto;

const LIGADO = envDebug || flags.debug;
const VISIBLE = flags.visible;

function ts() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

// tempo transcorrido desde o arranque, axuda a ver onde se vai o tempo
function transcorrido() {
  return String(((Date.now() - T0) / 1000).toFixed(1)).padStart(6) + 's';
}

// mensaxe sempre visible
function log(msg) {
  console.log(`${ts()} ${msg}`);
}

// mensaxe só co --debug activo
function trace(msg) {
  if (LIGADO) console.log(`${ts()}   ${msg}`);
}

// fase destacada
function step(msg) {
  console.log(`\n${ts()} ▶ ${msg}   (${transcorrido()})`);
}

function ok(msg) {
  console.log(`${ts()} ✅ ${msg}`);
}

function warn(msg) {
  console.warn(`${ts()} ⚠️ ${msg}`);
}

/**
 * Envolve unha promesa que pode quedar colgada e vai imprimindo "agardando..." cada `cadaMs`.
 * Só imprime co modo debug activo; sen el devolve a promesa tal cal.
 * Isto é o que permite ver que o scraper segue vivo nunha espera longa.
 */
function wait(label, promesa, cadaMs = 5000) {
  if (!LIGADO) return promesa;

  const inicio = Date.now();
  const id = setInterval(() => {
    const s = ((Date.now() - inicio) / 1000).toFixed(0);
    console.log(`${ts()}   ⏳ agardando ${label}… ${s}s`);
  }, cadaMs);

  return Promise.resolve(promesa).finally(() => clearInterval(id));
}

function ligado() { return LIGADO; }
function visible() { return VISIBLE; }
function timeoutMs() { return flags.timeoutMs || TIMEOUT_POR_DEFECTO_MS; }

module.exports = { log, trace, step, ok, warn, wait, ligado, visible, timeoutMs, extraerFlags, transcorrido };
