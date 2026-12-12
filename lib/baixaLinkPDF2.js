// uso:
// await baixaLinkPDF2(browser, table, el, ruta, dataPDFs[i], url, headersFiles, { page: newPage });

const fs = require('node:fs');
const path = require('node:path');

// se xa usas isto noutros sitios:
const { insertIntoTable } = require('./sqliteAccions'); // axusta a ruta se fai falta

// resolver filename desde Content-Disposition (soporta filename* e filename)
function resolveFilenameFromCD(cdHeader) {
  if (!cdHeader) return null;
  // RFC 5987: filename*=UTF-8''....
  let m = cdHeader.match(/filename\*=(?:UTF-8'')?["']?([^"';]+)["']?/i);
  if (!m) {
    // clásico: filename="..."
    m = cdHeader.match(/filename="?([^"';]+)"?/i);
  }
  if (m && m[1]) {
    try { return decodeURIComponent(m[1]); } catch { return m[1]; }
  }
  return null;
}

// sanea nome de ficheiro para non romper o FS
function sanitizeName(name) {
  return name.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').replace(/\s+/g, ' ').trim();
}

// Un PDF de verdade comeza pola sinatura "%PDF". Se non, é unha páxina HTML de erro
// (ex.: o WAF do portal devolve "Request Rejected" con content-type text/html).
function isPDFBuffer(buf) {
  return !!buf && buf.length > 4 && buf.subarray(0, 4).toString('latin1') === '%PDF';
}

// Descarga usando o propio navegador (fetch DENTRO da páxina aberta).
// Así viaxan as cookies de sesión, o Referer, o User-Agent e o fingerprint TLS do Chrome,
// que é o que esixe o WAF do portal. Cun fetch directo desde Bun/Node devolvía "Request Rejected".
// Devolve { contentType, buffer } ou null se non se puido descargar.
async function descargarDesdeNavegador(page, url) {
  if (!page || page.isClosed()) return null;

  let resultado;
  try {
    resultado = await page.evaluate(async (u) => {
      try {
        const r = await fetch(u, { credentials: 'include', redirect: 'follow' });
        const contentType = (r.headers.get('content-type') || '').toLowerCase();
        if (!r.ok) return { error: 'HTTP ' + r.status, contentType };
        const buf = new Uint8Array(await r.arrayBuffer());
        // btoa só acepta latin1: pasamos os bytes en anacos para non estourar a pila.
        let bin = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < buf.length; i += CHUNK) {
          bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
        }
        return { contentType, b64: btoa(bin) };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    }, url);
  } catch (e) {
    // páxina pechada/navegada a medio avaliar
    return null;
  }

  if (!resultado || resultado.error || !resultado.b64) {
    if (resultado && resultado.error) {
      console.warn('   ⚠️ descarga vía navegador fallou:', resultado.error);
    }
    return null;
  }

  return {
    contentType: resultado.contentType || '',
    buffer: Buffer.from(resultado.b64, 'base64'),
  };
}

// Descarga directa (sen navegador). Mantense como fallback cando non hai páxina dispoñible.
async function descargarDirecto(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`Erro HTTP ${response.status} ao descargar: ${url}`);
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const cd = response.headers.get('content-disposition') || '';
  const buffer = Buffer.from(await response.arrayBuffer());
  return { contentType, cd, buffer };
}

/**
 * Descarga un PDF dende a URL (do servlet) e gárdao en `ruta`.
 * Logo inserta o rexistro en `${table}_files`.
 *
 * Non garda nin rexistra nada se o servidor non devolve un PDF real (evita .pdf que son HTML).
 * Devolve a ruta gardada, ou null se non se gardou.
 *
 * @param {import('puppeteer').Browser} browser   // (non se usa aquí, pero mantemos a sinatura)
 * @param {string} table
 * @param {Array|string[]} el        // p.ex. [expediente, ...] → empregamos el[0] como id
 * @param {string} ruta              // directorio destino
 * @param {Array|string[]} dataPDFs  // p.ex. [dataPublicación, tipoDocumento]
 * @param {string} url               // URL directa do PDF (GetDocumentByIdServlet)
 * @param {Array|string[]} headersFiles
 * @param {{ page?: import('puppeteer').Page }} [opcions] // páxina do detalle, para descargar coa sesión
 */
async function baixaLinkPDF2(browser, table, el, ruta, dataPDFs, url, headersFiles, opcions = {}) {
  if (!url) throw new Error('baixaLinkPDF2: falta URL');
  if (!el || !el[0]) throw new Error('baixaLinkPDF2: falta identificador en el[0]');

  // asegúrate de que existe o directorio
  fs.mkdirSync(ruta, { recursive: true });

  // 1) Intentamos primeiro a descarga DENTRO do navegador (a que pasa o WAF).
  //    Se non hai páxina, facemos a descarga directa de sempre.
  let descarga = null;
  let cd = '';
  if (opcions.page) {
    descarga = await descargarDesdeNavegador(opcions.page, url);
  }
  if (!descarga) {
    const directa = await descargarDirecto(url);
    descarga = { contentType: directa.contentType, buffer: directa.buffer };
    cd = directa.cd;
  }

  const contentType = descarga.contentType;
  const buffer = descarga.buffer;

  // 2) Se non é un PDF de verdade, NON o gardamos: antes quedaban .pdf con HTML de erro dentro.
  if (!isPDFBuffer(buffer)) {
    console.warn(
      '   ⚠️ descarga descartada: non é un PDF (content-type:', contentType || 'descoñecido',
      ', bytes:', buffer.length, ') — non se garda nin se rexistra.'
    );
    return null;
  }

  // nome provisional por se o servidor non achega filename
  let fileName =
    sanitizeName(String(el[0]).replace(/\//g, '_')) +
    '_' +
    Math.random().toString(36).slice(2, 8) +
    '.pdf';

  // resolve filename se o servidor o fornece
  const cdName = resolveFilenameFromCD(cd);
  if (cdName) fileName = sanitizeName(cdName);

  if (!/\.pdf$/i.test(fileName)) fileName += '.pdf';

  const outPath = path.join(ruta, fileName);

  // evita duplicados, pero sobrescribe un ficheiro corrupto (HTML gardado como .pdf)
  let xaExisteValido = false;
  if (fs.existsSync(outPath)) {
    try {
      xaExisteValido = isPDFBuffer(fs.readFileSync(outPath).subarray(0, 5));
    } catch (e) {
      xaExisteValido = false;
    }
  }

  if (xaExisteValido) {
    console.log('   (xa existía) ', outPath);
  } else {
    fs.writeFileSync(outPath, buffer);
    console.log('   ✅ PDF gardado en:', outPath);
  }

  // inserta en BD: [nomeFicheiro, expediente(el[0]), tipoDocumento, dataPublicacion, url]
  // adapta a orde se no teu esquema é distinta
  try {
    insertIntoTable(`${table}_files`, headersFiles, [fileName, el[0], dataPDFs?.[1] ?? '', dataPDFs?.[0] ?? '', url]);
  } catch (e) {
    console.warn('⚠️ Non se puido inserir en BD:', e?.message || e);
  }

  return outPath;
}

module.exports = { baixaLinkPDF2, isPDFBuffer };
