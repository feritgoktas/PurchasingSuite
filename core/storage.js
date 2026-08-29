/**
 * core/storage.js — TEK veri erişim noktası
 *
 * Modüller dosya sistemine veya ağa doğrudan erişmez; tüm okuma/yazma
 * buradan geçer. Bu dosyanın dışa açtığı fonksiyon imzaları SÖZLEŞMEDİR ve
 * açık talimat olmadan değiştirilmez (CLAUDE.md bölüm 2 ve 8).
 *
 * Üç adaptör vardır:
 *   sunucu — server.js çalışıyorsa. Veri data/ altındaki JSON dosyalarıdır,
 *            kalıcıdır, üç kullanıcı aynı klasörü paylaşır.
 *   klasor — sunucu yoksa ama kullanıcı bir klasör seçtiyse. Veri doğrudan
 *            o klasöre JSON olarak yazılır (OneDrive / otel paylaşımı).
 *            Kalıcıdır; senkron istemcisi dosyaları kendisi dağıtır.
 *   bellek — ikisi de yoksa. data/ornek.json belleğe yüklenir; uygulama boş
 *            açılmaz ama yazılanlar sekme kapanınca kaybolur.
 *
 * Fiziksel saklama yeri değiştiğinde (ör. Firebase) yalnızca adaptör
 * değişir; modüllerde tek satır kod değişmez.
 */

import { kullaniciKodu } from "./auth.js";

const SEMA = 3;

/* Sema 2'de otel kodları HTL-01/HTL-02 yerine okunur kodlara geçti.
   Eşleme yalnızca göç içindir: yeni kayıt hiçbir zaman eski kodla yazılmaz.
   Kayıt ID'leri eski kodu taşımaya devam eder — ID asla değişmez (7.4). */
const OTEL_KODU_GOC = { "HTL-01": "BOSPHORUS", "HTL-02": "ISTANBUL" };
const OTEL_ESKI_KLASOR = { BOSPHORUS: "HTL-01", ISTANBUL: "HTL-02" };

let adapter = null;
let adapterKod = "bellek";
let kalici = false;

/* ------------------------------------------------------------------ *
 * Yol üretimi
 * ------------------------------------------------------------------ */

function donemKlasoru(modul, otelKodu, donem) {
  return `data/${modul}/${otelKodu}/${donem}`;
}

function veriYolu(modul, otelKodu, donem, kullanici) {
  return `${donemKlasoru(modul, otelKodu, donem)}/${kullanici}.json`;
}

function bosZarf(modul, otelKodu, donem, kullanici) {
  return {
    sema: SEMA,
    modul,
    otelKodu,
    donem,
    kullanici,
    guncelleme: new Date().toISOString(),
    kayitlar: [],
  };
}

/* ------------------------------------------------------------------ *
 * Adaptör: sunucu
 * ------------------------------------------------------------------ */

const sunucuAdapter = {
  async oku(yol) {
    const y = await fetch(`api/file?path=${encodeURIComponent(yol)}`);
    if (y.status === 404) return null;
    if (!y.ok) throw new Error(`Okunamadı: ${yol} (${y.status})`);
    return y.json();
  },
  async yaz(yol, icerik) {
    const y = await fetch(`api/file?path=${encodeURIComponent(yol)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(icerik, null, 1),
    });
    if (!y.ok) throw new Error(`Yazılamadı: ${yol} (${y.status})`);
  },
  async listele(klasor) {
    const y = await fetch(`api/list?dir=${encodeURIComponent(klasor)}`);
    if (!y.ok) return [];
    return y.json();
  },
};

/* ------------------------------------------------------------------ *
 * Adaptör: bellek
 * ------------------------------------------------------------------ */

function bellekAdapterKur(baslangic) {
  const kutu = new Map(Object.entries(baslangic || {}));
  return {
    async oku(yol) {
      const v = kutu.get(yol);
      return v ? JSON.parse(JSON.stringify(v)) : null;
    },
    async yaz(yol, icerik) {
      kutu.set(yol, JSON.parse(JSON.stringify(icerik)));
    },
    async listele(klasor) {
      const on = klasor.endsWith("/") ? klasor : klasor + "/";
      return [...kutu.keys()]
        .filter((y) => y.startsWith(on) && !y.slice(on.length).includes("/"))
        .map((y) => y.slice(on.length));
    },
  };
}

/* ------------------------------------------------------------------ *
 * Adaptör: klasör
 *
 * Tarayıcının File System Access API'si ile seçilen klasöre doğrudan yazar.
 * Klasör OneDrive ya da otel paylaşımı olabilir; senkronu istemci yapar.
 *
 * Tutamaç IndexedDB'de saklanır, böylece klasör bir kez seçilir. Ancak
 * tarayıcı sayfa her yüklendiğinde izni tazelemek için kullanıcı hareketi
 * ister; bu yüzden açılışta sessizce yalnızca izin zaten duruyorsa bağlanır,
 * durmuyorsa arayüz tek tıklık "bağlan" düğmesi gösterir.
 * ------------------------------------------------------------------ */

const TUTAMAC_DB = "purchasing-suite";
const TUTAMAC_MAGAZA = "tutamaclar";
const TUTAMAC_ANAHTAR = "veriKlasoru";

let klasorTutamaci = null;
let klasorBekliyorMu = false;

function idbSonuc(istek) {
  return new Promise((coz, red) => {
    istek.onsuccess = () => coz(istek.result);
    istek.onerror = () => red(istek.error);
  });
}

function idbMagaza(kip) {
  return new Promise((coz, red) => {
    const istek = indexedDB.open(TUTAMAC_DB, 1);
    istek.onupgradeneeded = () => istek.result.createObjectStore(TUTAMAC_MAGAZA);
    istek.onerror = () => red(istek.error);
    istek.onsuccess = () =>
      coz(istek.result.transaction(TUTAMAC_MAGAZA, kip).objectStore(TUTAMAC_MAGAZA));
  });
}

/* Depolama yoksa (gizli sekme, eski tarayıcı) uygulama çalışmaya devam
   etmeli — bu yüzden tutamaç işlemlerinin hatası yutulur. */
async function tutamacOku() {
  try {
    return (await idbSonuc((await idbMagaza("readonly")).get(TUTAMAC_ANAHTAR))) || null;
  } catch {
    return null;
  }
}

async function tutamacYaz(tutamac) {
  try {
    await idbSonuc((await idbMagaza("readwrite")).put(tutamac, TUTAMAC_ANAHTAR));
  } catch {
    /* saklanamadı — klasör bu oturumda çalışır, sonrakinde yeniden seçilir */
  }
}

async function tutamacSil() {
  try {
    await idbSonuc((await idbMagaza("readwrite")).delete(TUTAMAC_ANAHTAR));
  } catch {
    /* yok sayılır */
  }
}

/**
 * Seçilen klasörü veri kökü kabul eder. server.js gibi "data/" öneki
 * düşürülür: kullanıcının seçtiği klasörün kendisi data kökü olur.
 */
function klasorAdapterKur(kok) {
  async function klasorInin(parcalar, olustur) {
    let h = kok;
    for (const parca of parcalar) {
      try {
        h = await h.getDirectoryHandle(parca, { create: olustur });
      } catch {
        return null;
      }
    }
    return h;
  }

  function ayir(yol) {
    const parcalar = yol.replace(/^data\//, "").split("/").filter(Boolean);
    return { dosyaAdi: parcalar.pop(), klasorlar: parcalar };
  }

  return {
    async oku(yol) {
      const { dosyaAdi, klasorlar } = ayir(yol);
      const klasor = await klasorInin(klasorlar, false);
      if (!klasor) return null;
      try {
        const dosya = await (await klasor.getFileHandle(dosyaAdi)).getFile();
        const metin = await dosya.text();
        return metin.trim() ? JSON.parse(metin) : null;
      } catch {
        return null;
      }
    },

    async yaz(yol, icerik) {
      const { dosyaAdi, klasorlar } = ayir(yol);
      const klasor = await klasorInin(klasorlar, true);
      if (!klasor) throw new Error(`Klasör açılamadı: ${yol}`);
      const tutamac = await klasor.getFileHandle(dosyaAdi, { create: true });
      const akis = await tutamac.createWritable();
      await akis.write(JSON.stringify(icerik, null, 1));
      await akis.close();
    },

    async listele(klasorYolu) {
      const parcalar = klasorYolu.replace(/^data\//, "").split("/").filter(Boolean);
      const klasor = await klasorInin(parcalar, false);
      if (!klasor) return [];
      const adlar = [];
      for await (const [ad, giris] of klasor.entries()) {
        if (giris.kind === "file") adlar.push(ad);
      }
      return adlar;
    },
  };
}

/* ------------------------------------------------------------------ *
 * Başlatma
 * ------------------------------------------------------------------ */

/**
 * Sunucuyu yoklar, uygun adaptörü seçer.
 * @returns {Promise<"sunucu"|"bellek">}
 */
export async function storageBaslat() {
  try {
    const y = await fetch("api/ping", { cache: "no-store" });
    if (y.ok) {
      adapter = sunucuAdapter;
      adapterKod = "sunucu";
      kalici = true;
      return adapterKod;
    }
  } catch {
    /* sunucu yok — klasör, o da yoksa bellek denenir */
  }

  /* Daha önce klasör seçilmişse ve izin hâlâ duruyorsa sessizce bağlan.
     İzin tazelenmek istiyorsa kullanıcı hareketi gerekir; bu durumda
     bellek kipiyle açılır ve arayüz "bağlan" düğmesi gösterir. */
  const saklanan = await tutamacOku();
  if (saklanan) {
    try {
      if ((await saklanan.queryPermission({ mode: "readwrite" })) === "granted") {
        klasorTutamaci = saklanan;
        adapter = klasorAdapterKur(saklanan);
        adapterKod = "klasor";
        kalici = true;
        klasorBekliyorMu = false;
        return adapterKod;
      }
      klasorBekliyorMu = true;
    } catch {
      klasorBekliyorMu = false;
    }
  }

  let tohum = {};
  try {
    const y = await fetch("data/ornek.json", { cache: "no-store" });
    if (y.ok) tohum = await y.json();
  } catch {
    /* gösterim verisi de yoksa uygulama boş açılır */
  }

  adapter = bellekAdapterKur(tohum);
  adapterKod = "bellek";
  kalici = false;
  return adapterKod;
}

export function kaliciMi() {
  return kalici;
}

export function adapterAdi() {
  return adapterKod;
}

/* ------------------------------------------------------------------ *
 * Klasör kipi denetimi
 *
 * Bu fonksiyonlar yalnızca arayüz içindir; modüller kullanmaz. Mevcut
 * okuma/yazma imzaları değişmediği için sözleşme korunur (CLAUDE.md 8.3).
 * ------------------------------------------------------------------ */

/** Tarayıcı klasör seçmeyi destekliyor mu? Chrome ve Edge destekler. */
export function klasorDestekleniyorMu() {
  return typeof window.showDirectoryPicker === "function";
}

/** Klasör daha önce seçilmiş ama izin tazelenmeyi bekliyor mu? */
export function klasorBekliyor() {
  return klasorBekliyorMu;
}

/** Bağlı klasörün adı, yoksa null. */
export function klasorAdi() {
  return klasorTutamaci ? klasorTutamaci.name : null;
}

/**
 * Klasör seçtirir ve veri kökü yapar. Kullanıcı hareketinden çağrılmalıdır.
 * @returns {Promise<boolean>} seçim tamamlandıysa true
 */
export async function klasorSec() {
  const tutamac = await window.showDirectoryPicker({ mode: "readwrite" });
  if ((await tutamac.requestPermission({ mode: "readwrite" })) !== "granted") return false;
  await tutamacYaz(tutamac);
  klasorTutamaci = tutamac;
  adapter = klasorAdapterKur(tutamac);
  adapterKod = "klasor";
  kalici = true;
  klasorBekliyorMu = false;
  onbellekTemizle(); /* kurulum artık yeni klasörden okunmalı */
  return true;
}

/**
 * Daha önce seçilen klasöre yeniden bağlanır. Tarayıcı izni tazelemek için
 * kullanıcı hareketi istediğinden bu da bir tıklamadan çağrılmalıdır.
 * @returns {Promise<boolean>} bağlandıysa true
 */
export async function klasorBagla() {
  const saklanan = await tutamacOku();
  if (!saklanan) return false;
  if ((await saklanan.requestPermission({ mode: "readwrite" })) !== "granted") return false;
  klasorTutamaci = saklanan;
  adapter = klasorAdapterKur(saklanan);
  adapterKod = "klasor";
  kalici = true;
  klasorBekliyorMu = false;
  onbellekTemizle();
  return true;
}

/** Klasör bağını unutur. Çağıran arayüzü yeniden çizmelidir. */
export async function klasorCoz() {
  await tutamacSil();
  klasorTutamaci = null;
  klasorBekliyorMu = false;
}

function hazirMi() {
  if (!adapter) throw new Error("storageBaslat() çağrılmadı");
}

/* ------------------------------------------------------------------ *
 * Master dosyalar
 * ------------------------------------------------------------------ */

const masterOnbellek = new Map();

/* Arayüzden düzenlenebilen master listeler. Değişiklik config/ altına değil
   veri alanına yazılır: server.js yalnızca data/ altına yazar (bölüm 9) ve
   tek yazma kapısı korunur (bölüm 2.1). config/*.json ilk açılış
   varsayılanıdır; kurulum kaydı varsa o kazanır. */
const KURULUM_YOLU = "data/kurulum.json";
const KURULABILIR = ["oteller", "kategoriler"];

let kurulumOnbellek = null;

async function kurulumOku() {
  if (kurulumOnbellek) return kurulumOnbellek;
  let veri = null;
  try {
    if (adapter) veri = await adapter.oku(KURULUM_YOLU);
  } catch {
    /* kurulum kaydı yok — varsayılanlar kullanılır */
  }
  kurulumOnbellek = veri || {};
  return kurulumOnbellek;
}

/** Adaptör değişince (klasör bağlanınca) tüm master önbelleği düşer. */
function onbellekTemizle() {
  masterOnbellek.clear();
  kurulumOnbellek = null;
}

/**
 * Master listeyi döner. Pasif kayıtlar da gelir — geçmiş verinin
 * etiketleri kaybolmasın diye (CLAUDE.md bölüm 2.3).
 * @param {"urunler"|"tedarikciler"|"oteller"|"kategoriler"|"kullanicilar"} ad
 */
export async function master(ad) {
  if (masterOnbellek.has(ad)) return masterOnbellek.get(ad);

  let veri = null;
  if (KURULABILIR.includes(ad)) {
    const kurulum = await kurulumOku();
    if (Array.isArray(kurulum[ad]) && kurulum[ad].length) veri = kurulum[ad];
  }

  if (!veri) {
    const y = await fetch(`config/${ad}.json`, { cache: "no-store" });
    if (!y.ok) throw new Error(`Master okunamadı: ${ad}`);
    veri = await y.json();
  }

  masterOnbellek.set(ad, veri);
  return veri;
}

/** Bu master arayüzden düzenlenebilir mi? */
export function duzenlenebilirMaster(ad) {
  return KURULABILIR.includes(ad);
}

/**
 * Düzenlenebilir bir master listeyi kaydeder. Yalnızca admin çağırmalıdır
 * (bölüm 5); yetki denetimi arayüzdedir, güvenlik sınırı değildir.
 * @param {"oteller"|"kategoriler"} ad
 * @param {object[]} liste
 */
export async function masterYaz(ad, liste) {
  hazirMi();
  if (!KURULABILIR.includes(ad)) throw new Error(`Düzenlenemez master: ${ad}`);
  const mevcut = await kurulumOku();
  const kayit = {
    ...mevcut,
    sema: SEMA,
    modul: "kurulum",
    guncelleme: new Date().toISOString(),
    [ad]: liste,
  };
  await adapter.yaz(KURULUM_YOLU, kayit);
  kurulumOnbellek = kayit;
  masterOnbellek.delete(ad);
}

/** Yalnızca aktif kayıtlar. Yeni kayıt ekranlarındaki listeler bunu kullanır. */
export async function aktifMaster(ad) {
  return (await master(ad)).filter((k) => k.aktif !== false);
}

/* ------------------------------------------------------------------ *
 * Okuma
 * ------------------------------------------------------------------ */

async function otelListesiCoz(otelKodu) {
  if (!otelKodu || otelKodu === "*") return (await master("oteller")).map((o) => o.kod);
  return Array.isArray(otelKodu) ? otelKodu : [otelKodu];
}

/**
 * Bir dönemin kayıtlarını okur. Tüm kullanıcıların dosyaları birleştirilir;
 * okuma yetkisi herkeste ve her oteldedir (CLAUDE.md bölüm 5).
 *
 * @param {string} modul  "ledger" | "rfq" | "closing"
 * @param {string} donem  "2026-08"
 * @param {{otelKodu?: string|string[]}} [secenek]
 * @returns {Promise<object[]>} her kayıtta ayrıca `_kullanici` bulunur
 */
export async function oku(modul, donem, secenek = {}) {
  hazirMi();
  if (!donem) return [];

  const oteller = await otelListesiCoz(secenek.otelKodu);
  const tum = [];

  for (const otelKodu of oteller) {
    /* Sema 1 klasörleri de yoklanır, yoksa göç öncesi yazılmış kayıtlar
       görünmez olurdu. Aynı kullanıcı iki klasörde de varsa yeni kod kazanır. */
    const klasorler = [donemKlasoru(modul, otelKodu, donem)];
    const eskiKod = OTEL_ESKI_KLASOR[otelKodu];
    if (eskiKod) klasorler.push(donemKlasoru(modul, eskiKod, donem));

    const gorulen = new Set();

    for (const klasor of klasorler) {
      let dosyalar = [];
      try {
        dosyalar = await adapter.listele(klasor);
      } catch {
        continue; // dönem bu klasörde açılmamış
      }

      for (const dosya of dosyalar) {
        if (!dosya.endsWith(".json")) continue;
        if (gorulen.has(dosya)) continue;
        gorulen.add(dosya);
        try {
          const zarf = semaYukselt(await adapter.oku(`${klasor}/${dosya}`));
          if (!zarf) continue;
          for (const kayit of zarf.kayitlar || []) {
            if (kayit.aktif === false) continue;
            tum.push({ ...kayit, _kullanici: zarf.kullanici, _otel: zarf.otelKodu });
          }
        } catch (e) {
          console.warn("Okunamayan dosya atlandı:", dosya, e);
        }
      }
    }
  }
  return tum;
}

/**
 * Birden çok dönemi tek çağrıda okur (çeyreklik görünüm için).
 * @returns {Promise<Object<string, object[]>>} dönem koduna göre eşlenmiş liste
 */
export async function okuDonemler(modul, donemler, secenek = {}) {
  const sonuc = {};
  await Promise.all(
    donemler.map(async (d) => {
      sonuc[d] = await oku(modul, d, secenek);
    })
  );
  return sonuc;
}

/* ------------------------------------------------------------------ *
 * Yazma
 * ------------------------------------------------------------------ */

/**
 * Kayıt ekler veya günceller. Yalnızca oturumdaki kullanıcının kendi
 * dosyasına yazar; başka kullanıcının dosyası hiçbir koşulda açılmaz.
 *
 * @param {string} modul
 * @param {string} donem
 * @param {object} kayit  id varsa günceller, yoksa yeni id üretir
 * @returns {Promise<object>} yazılan kayıt
 */
export async function yaz(modul, donem, kayit) {
  hazirMi();
  const kullanici = kullaniciKodu();
  const otelKodu = kayit.otelKodu;
  if (!otelKodu) throw new Error("kayit.otelKodu zorunludur");
  if (!donem) throw new Error("donem zorunludur");

  const yol = veriYolu(modul, otelKodu, donem, kullanici);
  const zarf =
    semaYukselt(await adapter.oku(yol)) || bosZarf(modul, otelKodu, donem, kullanici);

  const temiz = { ...kayit };
  delete temiz._kullanici;
  delete temiz._otel;
  delete temiz._donem;

  if (!temiz.id) {
    temiz.id = idUret(modul, otelKodu, temiz.tarih, zarf.kayitlar);
    zarf.kayitlar.push(temiz);
  } else {
    const i = zarf.kayitlar.findIndex((k) => k.id === temiz.id);
    if (i === -1) {
      // Kayıt başka kullanıcının dosyasında; bu kural sessizce aşılmaz.
      throw new Error("Bu kayıt bu kullanıcıya ait değil: " + temiz.id);
    }
    zarf.kayitlar[i] = { ...zarf.kayitlar[i], ...temiz };
  }

  zarf.guncelleme = new Date().toISOString();
  await adapter.yaz(yol, zarf);
  return temiz;
}

/** Kaydı pasifleştirir. Fiziksel silme yapılmaz (CLAUDE.md bölüm 2.3). */
export async function pasifle(modul, donem, kayit) {
  return yaz(modul, donem, { id: kayit.id, otelKodu: kayit.otelKodu, aktif: false });
}

/* ------------------------------------------------------------------ *
 * Şema
 * ------------------------------------------------------------------ */

function semaYukselt(zarf) {
  if (!zarf) return null;
  if (!zarf.sema) zarf.sema = 1;

  /* sema 1 -> 2: otel kodları yeniden adlandırıldı. Dönüşüm bellekte yapılır;
     eski dosya elle düzenlenmez (7.6). Dosya, kullanıcı o dönemi bir daha
     kaydettiğinde yeni kodla yazılmış olur. */
  if (zarf.sema < 2) {
    if (OTEL_KODU_GOC[zarf.otelKodu]) zarf.otelKodu = OTEL_KODU_GOC[zarf.otelKodu];
    for (const kayit of zarf.kayitlar || []) {
      if (OTEL_KODU_GOC[kayit.otelKodu]) kayit.otelKodu = OTEL_KODU_GOC[kayit.otelKodu];
    }
    zarf.sema = 2;
  }

  /* sema 2 -> 3: ledger kaydı `gecerlilikTarihi` alanı kazandı (7.2).
     Alanın yokluğu "açık uçlu" demektir; dönüşüm yalnızca alanı görünür
     kılar, hiçbir kaydın anlamı değişmez. Eski dosya elle düzenlenmez —
     kullanıcı o dönemi bir daha kaydettiğinde alan dosyaya yazılmış olur. */
  if (zarf.sema < 3) {
    if (zarf.modul === "ledger") {
      for (const kayit of zarf.kayitlar || []) {
        if (kayit.gecerlilikTarihi === undefined) kayit.gecerlilikTarihi = null;
      }
    }
    zarf.sema = 3;
  }

  if (zarf.sema > SEMA) {
    console.warn(`Dosya bu sürümden yeni (sema ${zarf.sema}); salt okunur sayılmalı.`);
  }
  return zarf;
}

/**
 * Bir kaydın dosyalar arası benzersiz anahtarı.
 *
 * `id` tek başına yetmez: idUret() sırayı yalnızca kullanıcının kendi zarfı
 * içinde saydığı için aynı gün aynı otelde yazan iki kullanıcı aynı id'yi
 * üretir. Dosya sahibiyle birleşince anahtar benzersizleşir. Kayıtları
 * kullanıcı sınırı ötesinde eşleştiren her kod bunu kullanmalıdır.
 *
 * Not: bu, 7.4'teki ID kuralının bilinen bir kusurunu çevreler, düzeltmez.
 * ID biçiminin kendisi ancak açık talimatla değiştirilir.
 */
export function kayitAnahtari(kayit) {
  return `${kayit._kullanici ?? ""}|${kayit.id ?? ""}`;
}

/**
 * Verilen fiyat kayıtlarından yalnızca o gün geçerli olanları döndürür.
 *
 * İki eleme yapılır:
 *   1. Süresi dolmuş — `gecerlilikTarihi` referans tarihten önce.
 *   2. Aşılmış — aynı (otel + ürün + tedarikçi) üçlüsünde daha yeni tarihli
 *      bir kayıt var.
 *
 * Aşılma bilgisi SAKLANMAZ, hesaplanır. Saklansaydı yeni fiyatı giren
 * kullanıcının eski kaydı damgalaması gerekirdi; o kayıt başka kullanıcının
 * dosyasında olabilir ve `yaz()` bunu reddeder (CLAUDE.md bölüm 2.2).
 * Bu yüzden kayıt yalnızca *kendi* geçerliliğini beyan eder.
 *
 * @param {object[]} kayitlar
 * @param {string} [referansTarih] ISO gün; öntanımlı bugün
 * @returns {object[]} her üçlüden en çok bir kayıt
 */
export function guncelKayitlar(kayitlar, referansTarih) {
  const gun = referansTarih || new Date().toISOString().slice(0, 10);

  /* Sıralama okuma sırasına bırakılmaz: aynı tarihte iki kayıt varsa
     anahtar karara bağlar, böylece sonuç dosya sırasından bağımsız olur. */
  const dahaYeni = (a, b) =>
    (a.tarih || "") !== (b.tarih || "")
      ? (a.tarih || "") > (b.tarih || "")
      : kayitAnahtari(a) > kayitAnahtari(b);

  const enYeni = new Map();
  for (const k of kayitlar) {
    if (k.gecerlilikTarihi && k.gecerlilikTarihi < gun) continue;
    const anahtar = `${k.otelKodu}|${k.urunKodu}|${k.tedarikciKodu}`;
    const mevcut = enYeni.get(anahtar);
    if (!mevcut || dahaYeni(k, mevcut)) enYeni.set(anahtar, k);
  }
  return [...enYeni.values()];
}

/* ------------------------------------------------------------------ *
 * Yardımcılar
 * ------------------------------------------------------------------ */

const ON_EK = { ledger: "LDG", rfq: "RFQ", closing: "CLS" };

function idUret(modul, otelKodu, tarih, mevcut) {
  const on = ON_EK[modul] || "GEN";
  const g = (tarih || new Date().toISOString().slice(0, 10)).replace(/-/g, "");
  const govde = `${on}-${otelKodu.replace(/-/g, "")}-${g}`;
  let sira = 1;
  const kullanilan = new Set((mevcut || []).map((k) => k.id));
  while (kullanilan.has(`${govde}-${String(sira).padStart(4, "0")}`)) sira++;
  return `${govde}-${String(sira).padStart(4, "0")}`;
}
