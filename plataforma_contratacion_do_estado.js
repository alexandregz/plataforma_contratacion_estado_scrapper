/**
 * scrapper de Plataforma de Contratacion do Estado
 * 
 * Requerimentos: puppeteer, bun:sqlite, node:fs, node:stream, node:util
 *   execute: $ bun plataforma_contratacion_do_estado.js concello.json [database_nome (sen extension)]
 * 
 * ver exemplo.json para config
 * 
 * NOTA: empregar "node plataforma_contratacion_do_estado.js" se dá erro o sqlite3 de dyld[xxxx] ou similar
 */

// ten que ir de primeiro, para saltar o TLS_UNATHORIZED (se o cert est� mal configurado)
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const puppeteer = require('puppeteer');

// IMPORTANTE: vai antes de ler os argumentos, porque retira de process.argv os flags
// --debug / debug=true / --visible e así non se confunden co nome da BD.
const log = require('./lib/log');

// db (as de createTable, insertIntoTable,... empreganse no parseador e aqui non fan falha)
const { loadDB } = require('./lib/sqliteAccions');

// parseador de licitacions e contratos menores
const { parsearResultadosLicitacionsContratos } = require('./lib/parsearResultadosLicitacionsContratos');

// alerta de fallos silenciosos
const { enviarCorreoAlertas, enviarCorreoDebugStart, enviarCorreoDebugEnd, enviarCorreoUnicoAgregado } = require('./lib/enviarCorreoNovosExpedientes');

// detección de táboas que non produciron resultados con histórico previo
const { detectarFallosSilenciosos } = require('./lib/detectarFallosSilenciosos');


// --- uso
//  CONCELLO.json é un json key/value, sendo key o nome da entidade e value a URL directa (ver Perfil Contratante)
//  database.db e por se empregamos un ficheiro temporal (ames_skipped.json, por exemplo), para seguir gardando en taboas reais (ames.db, por exemplo)

// O WAF do portal (F5) responde ás veces cunha páxina "Request Rejected" en vez do perfil.
// Antes, o scraper esperaba un botón que nunca aparecía (timeout 0) e quedaba colgado.
function paginaRexeitada(page) {
  return page.evaluate(() => {
    const titulo = document.title || '';
    const corpo = (document.body && document.body.innerText || '').slice(0, 600);
    return /Request Rejected/i.test(titulo) || /Request Rejected/i.test(corpo);
  }).catch(() => false);
}

// O WAF do portal rexeita o UA de Chrome headless ("HeadlessChrome/158..."); cun UA normal si serve.
// page.setUserAgent non abonda porque as pestanas novas (target=_blank) volven ao UA do navegador,
// así que o UA hai que fixalo no lanzamento. Como non se coñece antes de arrancar o navegador,
// se é headless lánzase unha vez para lelo e reintrodúcese nos args. Custa ~1 s, unha soa vez.
async function lanzarNavegador() {
  const senVentana = !log.visible();
  const primeiro = await puppeteer.launch({ channel: 'chrome', headless: senVentana });
  if (!senVentana) return primeiro;

  const ua = await primeiro.userAgent();
  if (!/HeadlessChrome/i.test(ua)) return primeiro;

  const uaLimpo = ua.replace(/HeadlessChrome/g, 'Chrome');
  await primeiro.close();
  log.trace(`User-Agent headless reescrito a ${(uaLimpo.match(/Chrome\/[\d.]+/) || [''])[0]} (o WAF rexeita HeadlessChrome)`);

  return puppeteer.launch({
    channel: 'chrome',
    headless: true,
    args: [`--user-agent=${uaLimpo}`],
  });
}

function usage() {
  console.log('Uso: ' + process.argv[0] + ' ' + process.argv[1] + ' CONCELLO.json [DATABASE_NOME (sen .db)] [opcions]')
  console.log('  Opcions:')
  console.log('    --debug     amosa trazas detalladas e heartbeats das esperas')
  console.log('    --visible   abre o Chrome cunha ventá real (por defecto vai en headless)')
  console.log('    --timeout=N límite de espera en segundos (por defecto 60)')
  console.log('  Exemplos:')
  console.log('    bun ' + process.argv[1] + ' ames.json --debug')
  console.log('    DEBUG=1 bun ' + process.argv[1] + ' ames.json')
  process.exit(0);
}
if (!process.argv[2]) {
  usage()
}

// empregado como nome da database.db
const concello = process.argv[2].replace('.json', '')

let nome_db = concello
if (process.argv[3]) {
  nome_db = process.argv[3]
}

// cargar db
loadDB(nome_db)

// ler config
const { CONFIG } = require('./lib/config.js');

    // momento de inicio (para os correos de debug e a duración)
    const horaInicio = new Date();


(async () => {
  log.step(`Scrapper ${concello} (BD: ${nome_db})`)
  log.log(`Modo debug: ${log.ligado() ? 'ACTIVADO' : 'desactivado (usa --debug)'} · Chrome ${log.visible() ? 'VISIBLE' : 'headless'}`)

  try { await enviarCorreoDebugStart(concello); } catch (e) { console.error('Non se puido enviar o correo de inicio:', e); }
      const browser = await lanzarNavegador();
  log.ok('navegador lanzado')

  const page = await browser.newPage();

  //const timeout = 5000;
  // Antes era 0 (sen límite): calquera espera quedaba colgada para sempre e sen avisar.
  // Agora hai un límite configurábel con --timeout=SEGUNDOS (por defecto 60 s).
  const timeout = log.timeoutMs();
  page.setDefaultTimeout(timeout);
  log.trace(`timeout de Puppeteer: ${timeout}ms (cambia con --timeout=SEGUNDOS)`);

  {
    const targetPage = page;
    await targetPage.setViewport({
      width: 1800,
      height: 800
    })
  }

  // recolle o estado de cada táboa revisada para detectar fallos silenciosos ao final
  const resumos = [];
      const tablesRevisadas = [];

  // as entidades do .json vanse recorrendo unha a unha
  const nomesEntidades = Object.keys(CONFIG.ENTIDADES);
  let indiceEntidade = 0;
  for (const entidade in CONFIG.ENTIDADES) {
    indiceEntidade++;
    const entidade_db = entidade.replace(/ /g, "_")

    const url = CONFIG.ENTIDADES[entidade].url

    // GOTO pages
    log.step(`Entidade ${indiceEntidade}/${nomesEntidades.length}: ${entidade} (${entidade_db})`)
    log.log("📍 Aberta " + entidade + " de " + concello + ": " + url)
    {
      const targetPage = page;
      const promises = [];
      const startWaitingForEvents = () => {
        log.trace('  -> rexistrada espera de navegación')
        promises.push(targetPage.waitForNavigation());
      }
      startWaitingForEvents();
      // esta url hai que quitala manualmente, buscando o Perfil Contratante (ToDo extraelas automaticamente tamen?)
      log.trace('  goto da url da entidade…')
      await log.wait('carga da páxina da entidade', targetPage.goto(url));
      log.trace(`  goto rematado (url: ${targetPage.url().slice(0, 90)})`)
      await log.wait('navegación tras o goto', Promise.all(promises));
      log.trace('  páxina da entidade lista')

      if (await paginaRexeitada(page)) {
        log.warn('o portal respondeu "Request Rejected" (WAF). Non se pode continuar.')
        await browser.close();
        log.warn('Adoita ser límite de peticións por IP: agarda uns minutos e volve probar, ou executa con --visible.')
        process.exit(2);
      }

      // CLICK en LICITACIONS e CONTRATOS MENORES (que son os que nos importan, polo de agora)
      // object { nome_de_bd: value en input, ... }
      const TIPOS_A_REVISAR = { [entidade_db + '_licitacions']: "Licitaciones", [entidade_db + '_contratos_menores']: "Contratos Menores" };

      for (const db_name in TIPOS_A_REVISAR) {
        log.log(" ✏️ " + TIPOS_A_REVISAR[db_name] + "...")
        log.trace(`  buscando o botón input[value="${TIPOS_A_REVISAR[db_name]}"]`)
        {
          const targetPage = page;
          const promises = [];
          const startWaitingForEvents = () => {
            log.trace('  -> acción do click detectada, rexistro espera de navegación')
            promises.push(targetPage.waitForNavigation());
          }
          try {
            // A táboa e os botóns móstranse por AJAX despois do load: hai que agardar ao selector.
            await page.waitForSelector('input[value="' + TIPOS_A_REVISAR[db_name] + '"]', { timeout });
            await log.wait(`click en "${TIPOS_A_REVISAR[db_name]}"`, puppeteer.Locator.race([
              targetPage.locator('input[value="' + TIPOS_A_REVISAR[db_name] + '"]'),
            ])
              .setTimeout(timeout)
              .on('action', () => startWaitingForEvents())
              .click());
          } catch (e) {
            // Se o botón non aparece ou non é accionable, isto xa non colga: avisa e segue.
            log.warn(`non se puido premer "${TIPOS_A_REVISAR[db_name]}": ${e.message.split('\n')[0]}`);
            if (await paginaRexeitada(page)) {
              log.warn('a páxina é "Request Rejected" do WAF do portal: limita as peticións e volve probar máis tarde');
            }
            const atopados = await targetPage.$$eval(
              'input[type="submit"], input[type="button"], button, a',
              els => els.map(e => e.value || e.innerText || '').map(t => t.trim()).filter(Boolean).slice(0, 12)
            ).catch(() => []);
            log.warn(`botóns visibles na páxina: ${JSON.stringify(atopados)}`);
            log.warn('se a páxina mostra un aviso de cookies ou unha pantalla intermedia, proba con --visible');
            continue;
          }
          log.trace(`  click feito; esperas pendentes: ${promises.length}`)
          await log.wait('navegación tras o click', Promise.all(promises));
          log.trace(`  navegación rematada (url: ${targetPage.url().slice(0, 90)})`)
        }

        // exportada loxica a módulo
        log.step(`Analizando ${db_name}`)
        resumos.push(await parsearResultadosLicitacionsContratos(browser, page, db_name, concello, entidade))
            tablesRevisadas.push(db_name)
      }
    }
    console.log(" ");
  }

  // ALERTA de fallos silenciosos despois de revisar todas as entidades
  try { await enviarCorreoUnicoAgregado(concello, tablesRevisadas); } catch (e) { console.error('Non se puido enviar o correo único:', e); }

      const alertas = detectarFallosSilenciosos(resumos);
  if (alertas.length > 0) {
    try {
      await enviarCorreoAlertas(concello, alertas);
    } catch (e) {
      console.error('Non se puido enviar a alerta de fallo silencioso:', e);
    }
  } else {
    console.log(' ✅ Sen fallos silenciosos detectados');
  }

  await browser.close();

      // correo de fin de depuración (execución correcta)
      try { await enviarCorreoDebugEnd(concello, horaInicio); } catch (e) { console.error('Non se puido enviar o correo de fin:', e); }

})().catch(async (err) => {
  console.error(err);
      // correo de fin de depuración (execución con erro)
      try { await enviarCorreoDebugEnd(concello, horaInicio, err); } catch (e) { console.error('Non se puido enviar o correo de fin (erro):', e); }
  // alerta de erro fatal: o run morreu antes de rematar
  try {
    await enviarCorreoAlertas(concello, [`Erro fatal durante a execución: ${err.message || err}`]);
  } catch (e) {
    console.error('Non se puido enviar a alerta de erro fatal:', e);
  }
  process.exit(1);
});