/**
 * core/app.js — açılış, gezinme, ayarlar
 *
 * Modüller burada tembel yüklenir. Yeni bir modül eklemek için MODULLER
 * dizisine bir satır yazmak yeterlidir; başka hiçbir dosyaya dokunulmaz.
 */

import { i18nBaslat, dilAyarla, dil, t, ad as cevirAd, dilListesi } from "./i18n.js";
import * as A from "./auth.js";
import * as S from "./storage.js";
import { el, temizle, bildir, cekmece } from "./ui.js";

const MODULLER = [
  { kod: "ledger", yukle: () => import("../modules/ledger.js") },
  { kod: "rfq", yukle: () => import("../modules/rfq.js") },
  { kod: "closing", yukle: () => import("../modules/closing.js") },
];

const navKap = document.querySelector("[data-nav]");
const gorunumKap = document.querySelector("[data-view]");
const baslikKap = document.querySelector("[data-title]");
const kullaniciKap = document.querySelector("[data-user-switch]");
const otelSatiri = document.querySelector("[data-hotel-line]");
const depoSatiri = document.querySelector("[data-storage-mode]");

let aktifSayfa = "ledger";

baslat();

async function baslat() {
  try {
    await A.authBaslat();
    await i18nBaslat(A.tercihDil());
    await S.storageBaslat();
    depoSatiriCiz();
    await arayuzCiz();
    await sayfaAc(aktifSayfa);
  } catch (e) {
    console.error(e);
    gorunumKap.append(
      el("div", { class: "empty" }, [
        el("strong", { text: "Startup failed" }),
        String(e.message || e),
      ])
    );
  }
}

/** Sol alttaki kip satırı. Klasör bağlanıp çözüldükçe yeniden çağrılır. */
const KIP_SATIRI = {
  sunucu: "app.modeSaved",
  klasor: "app.modeFolder",
  bellek: "app.modeDemo",
};

function depoSatiriCiz() {
  depoSatiri.textContent = t(KIP_SATIRI[S.adapterAdi()]);
}

async function arayuzCiz() {
  const kullanici = A.aktifKullanici();
  const oteller = await S.master("oteller");
  const otel = oteller.find((o) => o.kod === kullanici.anaOtel);
  otelSatiri.textContent = cevirAd(otel?.ad) || kullanici.anaOtel;

  temizle(navKap);
  for (const m of MODULLER) {
    if (!A.modulErisimi(m.kod)) continue;
    const modulNav = { ledger: "nav.ledger", rfq: "nav.rfq", closing: "nav.closing" }[m.kod];
    navKap.append(
      el("button", {
        class: "rail__link",
        text: t(modulNav),
        "aria-current": aktifSayfa === m.kod ? "page" : null,
        onclick: () => sayfaAc(m.kod),
      })
    );
  }
  navKap.append(
    el("button", {
      class: "rail__link",
      text: t("nav.settings"),
      "aria-current": aktifSayfa === "settings" ? "page" : null,
      onclick: () => sayfaAc("settings"),
    })
  );

  temizle(kullaniciKap);
  kullaniciKap.append(
    el("div", { class: "field" }, [
      el("label", { text: t("app.signedInAs") }),
      el("select", {
        onchange: async (e) => {
          A.kullaniciSec(e.target.value);
          await dilAyarla(A.tercihDil());
          await arayuzCiz();
          await sayfaAc(aktifSayfa);
        },
      }, A.kullaniciListesi().map((k) =>
        el("option", {
          value: k.kullanici,
          text: k.adSoyad || k.kullanici,
          selected: k.kullanici === kullanici.kullanici,
        })
      )),
    ])
  );
}

async function sayfaAc(kod) {
  aktifSayfa = kod;
  temizle(gorunumKap);
  await arayuzCiz();

  if (kod === "settings") {
    baslikKap.textContent = t("nav.settings");
    gorunumKap.append(await ayarlarCiz());
    return;
  }

  const tanim = MODULLER.find((m) => m.kod === kod);
  if (!tanim) return;

  const m = await tanim.yukle();
  baslikKap.append(
    el("span", { text: t(m.navAnahtar) }),
    el("em", { text: "  " + t("app.titleHint") })
  );
  await m.ciz(gorunumKap);
}

async function ayarlarCiz() {
  const kap = el("div", { class: "settings" });

  if (!S.kaliciMi()) {
    kap.append(el("div", { class: "notice" }, [el("span", { text: t("app.demoNotice") })]));
  }

  kap.append(
    el("div", { class: "settings__row" }, [
      el("div", {}, [
        el("strong", { text: t("settings.language") }),
        el("span", { text: t("settings.languageHint") }),
      ]),
      el("select", {
        onchange: async (e) => {
          A.tercihDilYaz(e.target.value);
          await dilAyarla(e.target.value);
          await sayfaAc("settings");
          bildir(t("settings.languageSaved"));
        },
      }, dilListesi().map((d) =>
        el("option", { value: d.kod, text: d.etiket, selected: d.kod === dil() })
      )),
    ])
  );

  const oteller = await S.master("oteller");
  kap.append(
    el("div", { class: "settings__row" }, [
      el("div", {}, [
        el("strong", { text: t("settings.defaultHotel") }),
        el("span", { text: t("settings.defaultHotelHint") }),
      ]),
      /* Ana otel listeden kaldırılmışsa ad yerine kod gösterilir — satır boş kalmaz. */
      el("div", {
        class: "cell-strong",
        text: cevirAd(oteller.find((o) => o.kod === A.anaOtel())?.ad) || A.anaOtel(),
      }),
    ])
  );

  const kip = S.adapterAdi();
  const DEPO_ACIKLAMA = {
    sunucu: "settings.storageServer",
    klasor: "settings.storageFolder",
    bellek: "settings.storageMemory",
  };
  const DEPO_ROZETI = {
    sunucu: "storage.server",
    klasor: "storage.folder",
    bellek: "storage.memory",
  };

  kap.append(
    el("div", { class: "settings__row" }, [
      el("div", {}, [
        el("strong", { text: t("settings.storage") }),
        el("span", { text: t(DEPO_ACIKLAMA[kip]) }),
      ]),
      el("span", {
        class: `tag ${S.kaliciMi() ? "tag--fall" : "tag--warn"}`,
        text: t(DEPO_ROZETI[kip]),
      }),
    ])
  );

  kap.append(klasorSatiri());
  kap.append(await masterSatiri("oteller"), await masterSatiri("kategoriler"));

  kap.append(
    el("div", { class: "settings__row" }, [
      el("div", {}, [
        el("strong", { text: t("settings.role") }),
        el("span", { text: t("settings.roleHint") }),
      ]),
      el("span", { class: "tag tag--accent", text: A.aktifKullanici().rol }),
    ])
  );

  return kap;
}

/**
 * Ayarlar: veri klasörü satırı.
 *
 * Yalnızca arayüzdür — okuma ve yazma storage.js'te kalır (CLAUDE.md 2.1).
 * Klasör seçimi ve izin tazeleme tarayıcı tarafından kullanıcı hareketine
 * bağlandığı için her iki eylem de düğmeden tetiklenir.
 */
function klasorSatiri() {
  const aciklama = el("div", {}, [
    el("strong", { text: t("settings.folder") }),
    el("span", { text: t("settings.folderHint") }),
  ]);

  if (!S.klasorDestekleniyorMu()) {
    return el("div", { class: "settings__row" }, [
      aciklama,
      el("span", { class: "tag tag--warn", text: t("settings.folderUnsupported") }),
    ]);
  }

  /* Klasör değişince kip satırı ve ayarlar ekranı birlikte tazelenir. */
  async function sec(anahtar) {
    try {
      if (!(await S[anahtar]())) return;
    } catch {
      return; /* kullanıcı vazgeçti ya da izin vermedi */
    }
    bildir(t("settings.folderConnected"));
    depoSatiriCiz();
    await sayfaAc("settings");
  }

  const cocuklar = [];

  if (S.adapterAdi() === "klasor") {
    cocuklar.push(
      el("div", { class: "cell-strong", text: S.klasorAdi() }),
      el("button", { class: "btn", text: t("settings.folderChange"), onclick: () => sec("klasorSec") }),
      el("button", {
        class: "btn btn--ghost",
        text: t("settings.folderForget"),
        onclick: async () => {
          await S.klasorCoz();
          location.reload(); /* adaptörü bırakmanın tek temiz yolu */
        },
      })
    );
  } else if (S.klasorBekliyor()) {
    cocuklar.push(
      el("button", {
        class: "btn btn--primary",
        text: t("settings.folderReconnect"),
        onclick: () => sec("klasorBagla"),
      })
    );
  } else {
    cocuklar.push(
      el("button", {
        class: "btn btn--primary",
        text: t("settings.folderChoose"),
        onclick: () => sec("klasorSec"),
      })
    );
  }

  return el("div", { class: "settings__row" }, [
    aciklama,
    el("div", { class: "aksiyon" }, cocuklar),
  ]);
}

/* ------------------------------------------------------------------ *
 * Ayarlar: düzenlenebilir master listeler
 * ------------------------------------------------------------------ */

const MASTER_BASLIK = { oteller: "settings.hotels", kategoriler: "settings.categories" };
const MASTER_IPUCU = { oteller: "settings.hotelsHint", kategoriler: "settings.categoriesHint" };
const SLOT_SAYISI = { oteller: 3, kategoriler: 10 };

/** Ayarlar satırı: kaç tanesi aktif, ve admin ise düzenleme düğmesi. */
async function masterSatiri(ad) {
  const liste = await S.master(ad);
  const aktifSayi = liste.filter((k) => k.aktif !== false).length;
  const cocuklar = [
    el("div", {
      class: "cell-strong",
      text: aktifSayi === liste.length ? String(liste.length) : `${aktifSayi} / ${liste.length}`,
    }),
  ];

  /* Master düzenleme yalnızca admin (CLAUDE.md 5). Bu arayüz seviyesindedir,
     güvenlik sınırı değildir — veriye erişen herkes dosyayı değiştirebilir. */
  if (A.adminMi()) {
    cocuklar.push(
      el("button", { class: "btn", text: t("common.edit"), onclick: () => masterDuzenle(ad) })
    );
  }

  return el("div", { class: "settings__row" }, [
    el("div", {}, [
      el("strong", { text: t(MASTER_BASLIK[ad]) }),
      el("span", { text: t(MASTER_IPUCU[ad]) }),
    ]),
    el("div", { class: "aksiyon" }, cocuklar),
  ]);
}

/**
 * Otel ve kategori listelerini düzenler.
 *
 * Ad alanı yalnızca seçili dilin karşılığını değiştirir; öbür dil korunur.
 * Otel kodu düzenlenemez — veri yolları ve ID'ler onu taşır (7.4). Kategori
 * kodu yalnızca boş slotta girilebilir; dolu bir kodun değişmesi ürünlerin
 * kategori bağını koparırdı.
 *
 * Boş bırakılan slot listeye girmez; böylece bir satır silinmiş olur. Kayıt
 * silme kuralı (2.3) veri kayıtları içindir, tanım listeleri için değil.
 */
async function masterDuzenle(ad) {
  const mevcut = await S.master(ad);
  const otelMi = ad === "oteller";
  const alanlar = [];

  for (let i = 0; i < SLOT_SAYISI[ad]; i++) {
    const k = mevcut[i];
    const no = `${i + 1}.`;

    if (otelMi) {
      alanlar.push({
        ad: `isim${i}`,
        etiket: `${no} ${t("settings.rowName")} — ${k ? k.kod : ""}`,
        deger: k ? cevirAd(k.ad) : "",
      });
      alanlar.push({
        ad: `aktif${i}`,
        etiket: `${no} ${t("settings.rowActive")}`,
        tip: "select",
        deger: k && k.aktif === false ? "0" : "1",
        secenekler: [
          { deger: "1", etiket: t("settings.rowOn") },
          { deger: "0", etiket: t("settings.rowOff") },
        ],
      });
    } else {
      alanlar.push({ ad: `kod${i}`, etiket: `${no} ${t("settings.rowCode")}`, deger: k ? k.kod : "" });
      alanlar.push({
        ad: `isim${i}`,
        etiket: `${no} ${t("settings.rowName")}`,
        deger: k ? cevirAd(k.ad) : "",
      });
    }
  }

  cekmece(t(MASTER_BASLIK[ad]), alanlar, async (degerler) => {
    const yeni = [];
    for (let i = 0; i < SLOT_SAYISI[ad]; i++) {
      const onceki = otelMi ? mevcut[i] : null;
      const kod = otelMi
        ? onceki && onceki.kod
        : String(degerler[`kod${i}`] || "").trim().toUpperCase();
      if (!kod) continue;

      const eski = onceki || mevcut.find((m) => m.kod === kod);
      const isim = String(degerler[`isim${i}`] || "").trim();

      yeni.push({
        kod,
        ad: { ...(eski && eski.ad), [dil()]: isim || kod },
        aktif: otelMi ? degerler[`aktif${i}`] === "1" : !eski || eski.aktif !== false,
      });
    }

    await S.masterYaz(ad, yeni);
    bildir(t("settings.saved"));
    await arayuzCiz();
    await sayfaAc("settings");
  });
}
