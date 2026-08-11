/**
 * tools/paketle.js — uygulamayı tek dosyalık, bağımsız bir HTML'e paketler.
 *
 *   node tools/paketle.js                 → dagitim/purchasing-suite.html
 *   node tools/paketle.js /yol/cikti.html → belirtilen yola
 *
 * Üretilen dosya hiçbir sunucuya ihtiyaç duymaz; çift tıklayıp açılır.
 * Gösterim amaçlıdır — yazılanlar sekme kapanınca kaybolur (bellek kipi).
 *
 * İki engel kaldırılır:
 *
 *   1. ES modülleri. Tarayıcı file:// üzerinden modül yükleyemez (CORS).
 *      Modüller küçük bir kayıt defterine çevrilip klasik script olur.
 *
 *   2. fetch(). file:// üzerinde komşu dosya okunamaz. Gömülü dosyalardan
 *      okuyan bir vekil konur; "api/..." bilerek başarısız döner ve
 *      core/storage.js kendi bellek kipine düşer.
 *
 * Kaynak dosyalar okunur, asla değiştirilmez. Dönüşüm yalnızca çıktıdadır,
 * bu yüzden CLAUDE.md bölüm 2.1 (tek yazma kapısı) korunur.
 */
const fs = require("fs");
const path = require("path");

const KOK = path.resolve(__dirname, "..");
const CIKTI = process.argv[2] || path.join(KOK, "dagitim", "purchasing-suite.html");

/* Bağımlılık sırasına göre — __req çağrıldığı anda değerlendirir. */
const MODULLER = [
  "core/i18n.js",
  "core/auth.js",
  "core/ui.js",
  "core/storage.js",
  "modules/ledger.js",
  "modules/rfq.js",
  "modules/closing.js",
  "core/app.js",
];

/* fetch vekilinin karşılayacağı dosyalar. Yeni bir master eklenirse buraya. */
const GOMULU = [
  "config/oteller.json",
  "config/kategoriler.json",
  "config/urunler.json",
  "config/tedarikciler.json",
  "config/kullanicilar.json",
  "config/i18n/en.json",
  "config/i18n/tr.json",
  "data/ornek.json",
];

const oku = (p) => fs.readFileSync(path.join(KOK, p), "utf8");

/* ------------------------------------------------------------------ *
 * Modül dönüşümü
 * ------------------------------------------------------------------ */

/** "./i18n.js" (core/app.js içinden) → "core/i18n.js" */
function coz(kaynakId, hedef) {
  return path.posix.normalize(path.posix.join(path.posix.dirname(kaynakId), hedef));
}

function donustur(id, metin) {
  if (metin.includes("</script")) {
    throw new Error(`${id} içinde </script geçti — gömme bozulur`);
  }

  /* Dışa aktarılan adları dönüşümden ÖNCE topla. */
  const disaAktarilan = new Set();
  for (const [, ad] of metin.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) {
    disaAktarilan.add(ad);
  }
  for (const [, , ad] of metin.matchAll(/^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) {
    disaAktarilan.add(ad);
  }

  let g = metin;

  /* import * as NS from "..." */
  g = g.replace(
    /^import\s*\*\s*as\s+([\w$]+)\s+from\s*["']([^"']+)["'];?/gm,
    (_, ns, yol) => `const ${ns} = __req(${JSON.stringify(coz(id, yol))});`
  );

  /* import { a, b as c } from "..." — çok satırlı olabilir */
  g = g.replace(
    /^import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["'];?/gm,
    (_, icerik, yol) => {
      const baglar = icerik
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const m = s.match(/^([\w$]+)\s+as\s+([\w$]+)$/);
          return m ? `${m[1]}: ${m[2]}` : s;
        })
        .join(", ");
      return `const { ${baglar} } = __req(${JSON.stringify(coz(id, yol))});`;
    }
  );

  /* Dinamik import("...") — app.js'teki tembel modül yüklemesi. */
  g = g.replace(
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    (_, yol) => `__reqAsync(${JSON.stringify(coz(id, yol))})`
  );

  g = g.replace(/^export\s+(?=(async\s+)?function|const|let|var)/gm, "");

  /* Getter ile bağlanır: canlı bağ korunur, bildirim sırası önemsizleşir. */
  const bagla = [...disaAktarilan]
    .map((ad) => `  Object.defineProperty(__x, ${JSON.stringify(ad)}, { get: () => ${ad}, enumerable: true });`)
    .join("\n");

  return `__tanim(${JSON.stringify(id)}, function (__x) {\n${g}\n${bagla}\n});`;
}

/* ------------------------------------------------------------------ *
 * Çalışma zamanı
 * ------------------------------------------------------------------ */

const CALISMA = `
/* --- gömülü dosyalar için fetch vekili -------------------------------- *
 * Gerçek fetch ile aynı sözleşme: .ok, .status, .json(), .text().
 * Dosyalar metin tutulur ve her okumada yeniden ayrıştırılır; böylece bir
 * çağıranın veriyi değiştirmesi diğerini etkilemez.
 * --------------------------------------------------------------------- */
(function () {
  function yanit(tamam, govde) {
    return Promise.resolve({
      ok: tamam,
      status: tamam ? 200 : 404,
      json: function () { return Promise.resolve(JSON.parse(govde)); },
      text: function () { return Promise.resolve(govde); },
    });
  }
  window.fetch = function (istek) {
    var yol = String(istek).replace(/^\\.\\//, "").split("?")[0];
    if (yol.indexOf("api/") === 0) return yanit(false, "{}");
    if (Object.prototype.hasOwnProperty.call(__FILES, yol)) return yanit(true, __FILES[yol]);
    return yanit(false, "{}");
  };
})();

/* --- modül kayıt defteri ---------------------------------------------- */
var __kayit = {};
var __onbellek = {};
function __tanim(id, fn) { __kayit[id] = fn; }
function __req(id) {
  if (__onbellek[id]) return __onbellek[id];
  var fn = __kayit[id];
  if (!fn) throw new Error("Modul bulunamadi: " + id);
  var x = (__onbellek[id] = {});
  fn(x);
  return x;
}
function __reqAsync(id) {
  try { return Promise.resolve(__req(id)); }
  catch (e) { return Promise.reject(e); }
}
`;

/* ------------------------------------------------------------------ *
 * Derleme
 * ------------------------------------------------------------------ */

const dosyalar = {};
for (const y of GOMULU) dosyalar[y] = oku(y);

const govdeler = MODULLER.map((id) => donustur(id, oku(id))).join("\n\n");

/* index.html'in yalnızca gövdesi alınır; <head> gerektiğinde eklenir. */
const govde = oku("index.html").match(/<body>([\s\S]*?)<script/)[1].trim();

/* JSON'lar <script> içine giriyor: "<" kaçırılmazsa etiket erken kapanır. */
const filesLiteral = JSON.stringify(dosyalar).replace(/</g, "\\u003c");

const cikti = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Purchasing Suite</title>
<style>
/* Uygulama tek bir görsel dünyaya bağlı: mürekkep ve kağıt (app.css).
   Sayfa karanlık temada açılsa da uygulama kendi zeminini korur. */
:root { color-scheme: light; }
html, body { margin: 0; padding: 0; background: #F7F7F4; }

${oku("app.css")}
</style>
</head>
<body>

${govde}

<script>
var __FILES = ${filesLiteral};
${CALISMA}
${govdeler}

__req("core/app.js");
</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(CIKTI), { recursive: true });
fs.writeFileSync(CIKTI, cikti, "utf8");

console.log(`Yazıldı : ${CIKTI}`);
console.log(`Boyut   : ${(Buffer.byteLength(cikti) / 1024).toFixed(1)} KB`);
console.log(`Modül   : ${MODULLER.length}, gömülü dosya: ${GOMULU.length}`);
