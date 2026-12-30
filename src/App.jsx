import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Plus, Search, X, Printer, Trash2, Save, ArrowLeft, Lock, Smartphone, AlertCircle, Loader2, Tag, ArchiveRestore, Archive, MessageSquare, ChevronDown, Mail, Package } from "lucide-react";
// jsPDF n'est plus importé ici en statique : il est chargé à la demande
// (voir generateTicketPDF) pour éviter d'alourdir le chargement initial
// de l'application avec une librairie utilisée seulement à l'impression.

const LABEL_PRESETS = [
  { id: "pos80", label: "POS80", w: 100, h: 60 },
  { id: "50x30", label: "50 × 30 mm", w: 50, h: 30 },
  { id: "40x30", label: "40 × 30 mm", w: 40, h: 30 },
  { id: "62x29", label: "62 × 29 mm (Brother DK)", w: 62, h: 29 },
  { id: "57x32", label: "57 × 32 mm", w: 57, h: 32 },
  { id: "custom", label: "Personnalisé", w: null, h: null },
];

const ACCESSOIRES = [
  { key: "sacoche", label: "Sacoche" },
  { key: "chargeur", label: "Chargeur" },
  { key: "souris", label: "Souris" },
  { key: "usbWifi", label: "Usb / Wifi" },
];

const ETATS = ["Excellent", "Bon", "Moyen", "Mauvais", "Autres"];

const ETAT_COLOR = {
  Excellent: "#4FB08A",
  Bon: "#7FC7A8",
  Moyen: "#E8A33D",
  Mauvais: "#E2604F",
  Autres: "#8B93A1",
};

const STATUTS = ["Reçu", "En cours", "Attente retour client", "Attente pièces", "Prêt", "Appel/SMS", "Restitué"];

const STATUT_COLOR = {
  "Reçu": "var(--text-muted)",
  "En cours": "var(--amber)",
  "Prévu": "var(--amber)",
  "Attente retour client": "var(--red)",
  "Attente pièces": "var(--red)",
  "Prêt": "var(--teal)",
  "Appel/SMS": "#C5F527",
  "Restitué": "var(--teal)",
};

// Le statut "Prêt" s'affiche "Effectué" pour une fiche "Sur site"
// (mêmes fonctions exactement : archivage automatique, etc.) — c'est
// uniquement l'intitulé qui change selon le service, jamais la valeur
// stockée.
function statutLabel(statut, service) {
  if (statut === "Prêt" && service === "Sur site") return "Effectué";
  return statut;
}

const SERVICE_COLOR = {
  "Informatique": "royalblue",
  "Téléphonie": "seagreen",
  "Imprimante": "chocolate",
  "Tablette": "burlywood",
  "Appeler le client": "white",
  "Sur site": "white",
  "Autre": "green",
};

const SERVICES = ["Informatique", "Téléphonie", "Imprimante", "Tablette"];

// Une fiche appartient à un service donné soit parce que son champ
// "service" le vaut directement, soit parce qu'elle est "Appeler le
// client" (ou "Sur site") avec ce département comme service concerné —
// dans ce cas elle doit aussi apparaître dans l'onglet Informatique/
// Téléphonie correspondant sur la page principale ("Autre" n'a pas
// d'onglet dédié, ça reste sans effet pour ce choix).
function matchesService(ticket, service) {
  if (ticket.service === service) return true;
  if (ticket.service === "Appeler le client" && ticket.appelDepartement === service) return true;
  if (ticket.service === "Sur site" && ticket.surSiteType === service) return true;
  return false;
}

// Statuts autorisés pour une fiche "Sur site" : uniquement ces trois-là.
const SUR_SITE_STATUTS = ["Reçu", "Prévu", "En cours", "Prêt"];

// ── Fonctionnalité SMS (minimaliste, Android + Google Messages uniquement) ──
// Atelier SAV ne fait que préparer le message et ouvrir l'application SMS
// par défaut du téléphone via le schéma d'URL standard "sms:" — il n'envoie
// jamais rien lui-même, ne lit et ne stocke aucun historique de conversation.
// Note technique : une page web ne peut pas vérifier que "Google Messages"
// précisément est l'application utilisée (c'est un réglage du téléphone,
// pas quelque chose d'accessible au navigateur) ; on cible donc Android de
// façon fiable, et on s'appuie sur le fait que Google Messages est
// l'application SMS par défaut sur la grande majorité des téléphones Android.
function isAndroidDevice() {
  return typeof navigator !== "undefined" && /android/i.test(navigator.userAgent || "");
}

// Adresse IPv4 de l'imprimante POS80 (champ facultatif : vide = pas de
// bouton POS80). Seules les adresses du réseau local sont acceptées, comme
// côté serveur.
function isValidPrinterIp(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec((ip || "").trim());
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// Paliers proposés pour le délai de "Retour à l'accueil" automatique
// (enregistrement + retour à la liste après inactivité sur une fiche) :
// 0 = désactivé, puis 22, 42, 62, 82... par tranches de 20 secondes.
const RETURN_HOME_OPTIONS = [0, 22, 42, 62, 82, 102, 122, 142, 162, 182, 202];

const SMS_TEMPLATES = [
  {
    key: "pret",
    label: "Appareil prêt",
    text: "{companyName}\nBonjour, votre {appareil} est prêt{e} et disponible.\nVous pouvez venir {le} récupérer aux horaires d'ouverture habituels.\nPour plus d'informations, contactez-nous au {companyPhone}.",
  },
  {
    key: "pieces",
    label: "En attente de pièces",
    text: "{companyName}\nBonjour, petit contretemps : il nous manque des pièces pour votre {appareil}.\nNous vous informerons dès que l'intervention pourra reprendre.\nPour toute question : {companyPhone}.",
  },
  {
    key: "accord",
    label: "Besoin d'informations / accord client",
    text: "Bonjour, nous avons besoin de vous contacter au sujet de votre {appareil}.\nMerci de nous appeler au {companyPhone} {companyName}.",
  },
  {
    key: "devis",
    label: "Devis / accord nécessaire",
    // Le texte est construit dynamiquement dans buildSmsMessage à partir
    // des lignes de pièces réellement remplies (voir plus bas).
  },
  {
    key: "rappel",
    label: "Rappel de récupération",
    text: "Bonjour, votre {appareil} est disponible en magasin et en attente de récupération.\nPour toute information : {companyPhone} {companyName}.",
  },
  {
    key: "irreparable",
    label: "Réparation impossible",
    text: "{companyName}\nBonjour, après diagnostic, votre {appareil} ne peut malheureusement pas être réparé{e} par nos services.\nContactez-nous au {companyPhone}.",
  },
  {
    key: "refus",
    label: "Refus de réparation",
    text: "Suite à votre refus de réparation, votre {appareil} reste disponible en magasin ;\npour toute information, contactez-nous au : {companyPhone} {companyName}.",
  },
  {
    key: "cartouche",
    label: "Cartouche compatible",
    // Uniquement proposé pour une imprimante au statut "Attente retour
    // client" (voir getSmsTemplatesForStatus). Si la tarification est
    // renseignée, le détail des prix est ajouté (voir buildSmsMessage).
    text: "Bonjour, le blocage de votre imprimante est dû à des cartouches compatibles. L'imprimante les détecte comme non originales et bloque les impressions.\nPour débloquer la situation, il faut acheter une cartouche de marque d'origine.",
    cartoucheOnly: true,
  },
  {
    key: "messAbs",
    label: "Mess.Abs.",
    text: "Bonjour, nous avons tenté de vous joindre par téléphone le {date} à {heure}, sans succès.\nMerci de nous rappeler au {companyPhone} {companyName}.",
    // Uniquement proposé quand la fiche est en "Appeler le client" (voir
    // getSmsTemplatesForStatus) — utilise la date/heure d'appel prévue.
    appelOnly: true,
  },
  {
    key: "surSiteRecap",
    label: "Récap Sur site (sans destinataire)",
    // Uniquement proposé pour une fiche "Sur site" au statut "En cours"
    // (voir getSmsTemplatesForStatus). Ne sert pas à contacter le client :
    // le texte est construit à part dans buildSmsMessage, et envoyé sans
    // numéro de destinataire pré-rempli (voir sendSmsTemplate) pour que
    // l'utilisateur choisisse lui-même à qui le transmettre.
    surSiteOnly: true,
  },
  { key: "custom", label: "Message personnalisé" },
];

// Selon le statut de la fiche, seuls certains messages prédéfinis sont
// proposés dans le menu SMS (voir demande spécifique) :
// - "Appel/SMS" : les 6 messages de base (comportement d'origine)
// - "Attente retour client" : uniquement Besoin d'infos/accord (3), Devis/accord (4), Message personnalisé (6)
// - "Attente pièces" : uniquement En attente de pièces (2), Message personnalisé (6)
// Le message "Mess.Abs." (appelOnly) s'ajoute en plus, uniquement quand
// le Service de la fiche est "Appeler le client", quel que soit le statut.
const SMS_TEMPLATE_KEYS_BY_STATUS = {
  "Appel/SMS": ["pret", "pieces", "accord", "devis", "rappel", "irreparable", "refus", "custom"],
  "Attente retour client": ["accord", "devis", "irreparable", "custom"],
  "Attente pièces": ["pieces", "custom"],
  // "En cours" : bouton SMS visible, mais seule la base "Message
  // personnalisé" est proposée — Mess.Abs. s'ajoute automatiquement
  // (voir getSmsTemplatesForStatus) si le Service est "Appeler le
  // client", et le bouton "Appel Client" suit la même condition côté
  // rendu du modal, indépendamment du statut. Pour une fiche "Sur
  // site", "Récap Sur site" s'ajoute aussi ici (voir plus bas).
  "En cours": ["custom"],
  "Prêt": ["pret", "custom"],
};

// "Cartouche compatible" : imprimante (Service Imprimante, ou Appeler le
// client pour l'Imprimante) au statut "Attente retour client" uniquement.
function cartoucheAllowed(statut, ticket) {
  return statut === "Attente retour client" && !!ticket && smsDeviceInfo(ticket).nom === "imprimante";
}

// Lignes de tarification renseignées (pièces, main d'œuvre, total), ou
// null si rien n'est rempli.
function pricingLines(ticket) {
  const pieces = (ticket && ticket.pieces) || [];
  const filled = pieces.filter((p) => p.piece && p.piece.trim() !== "");
  const lines = filled.map((p) => `${p.piece.trim()} : ${Number(p.tarifPiece) || 0} € TTC`);
  const mo1 = Number(pieces[0]?.tarifMo) || 0;
  if (mo1 > 0) lines.push(`Main d'œuvre : ${mo1} € TTC`);
  if (lines.length === 0) return null;
  lines.push(`Total : ${Number(pieces[0]?.total) || 0} € TTC`);
  return lines;
}

function getSmsTemplatesForStatus(statut, service, ticket) {
  const keys = SMS_TEMPLATE_KEYS_BY_STATUS[statut];
  let list = keys ? SMS_TEMPLATES.filter((t) => keys.includes(t.key)) : SMS_TEMPLATES.slice();
  list = list.filter((t) => !t.cartoucheOnly);
  if (cartoucheAllowed(statut, ticket)) {
    const cart = SMS_TEMPLATES.find((t) => t.key === "cartouche");
    const customIdx = list.findIndex((t) => t.key === "custom");
    list = customIdx !== -1
      ? [...list.slice(0, customIdx), cart, ...list.slice(customIdx)]
      : [...list, cart];
  }
  if (service === "Appeler le client") {
    const messAbs = SMS_TEMPLATES.find((t) => t.key === "messAbs");
    if (messAbs && !list.includes(messAbs)) {
      const customIdx = list.findIndex((t) => t.key === "custom");
      list = customIdx !== -1
        ? [...list.slice(0, customIdx), messAbs, ...list.slice(customIdx)]
        : [...list, messAbs];
    }
  }
  if (service === "Sur site" && statut === "En cours") {
    const recap = SMS_TEMPLATES.find((t) => t.key === "surSiteRecap");
    if (recap && !list.includes(recap)) {
      const customIdx = list.findIndex((t) => t.key === "custom");
      list = customIdx !== -1
        ? [...list.slice(0, customIdx), recap, ...list.slice(customIdx)]
        : [...list, recap];
    }
  }
  return list;
}

// Terme employé dans les SMS à la place de "appareil", selon le Service de
// la fiche (Informatique = ordinateur, Téléphonie = téléphone, Imprimante =
// imprimante, Tablette = tablette). Pour "Appeler le client", on utilise le
// service choisi dans la fiche ; pour "Sur site", Informatique = ordinateur.
// Dans tous les autres cas : "appareil".
function smsDeviceInfo(ticket) {
  const NOUNS = {
    Informatique: { nom: "ordinateur", fem: false },
    Téléphonie: { nom: "téléphone", fem: false },
    Imprimante: { nom: "imprimante", fem: true },
    Tablette: { nom: "tablette", fem: true },
  };
  let svc = ticket && ticket.service;
  if (svc === "Appeler le client") svc = ticket.appelDepartement;
  else if (svc === "Sur site") svc = ticket.surSiteType === "Informatique" ? "Informatique" : "";
  return NOUNS[svc] || { nom: "appareil", fem: false };
}

// Renvoie le libellé de l'intervention (Install Os / imprimante) à "à faire"
// dont la zone "Préciser" est vide, sinon null.
function missingPrecision(t) {
  const tc = (t && t.taches) || {};
  if (tc.installOs === "à faire" && !(t.installOsDetail || "").trim()) return "Install Os";
  if (tc.imprimante === "à faire" && !(t.imprimanteDetail || "").trim()) return "Imprimante";
  return null;
}

function buildSmsMessage(templateKey, customText, config, ticket) {
  const { nom } = smsDeviceInfo(ticket);
  const companyName = (config.companyName || "").trim();
  const companyPhone = (config.companyPhone || "").trim();
  if (templateKey === "custom") {
    const text = (customText || "").trim();
    return `${text} ${companyName} ${companyPhone}`.trim();
  }
  if (templateKey === "devis") {
    // Message construit dynamiquement : seules les lignes de pièces
    // réellement remplies (nom de la pièce saisi) sont incluses, avec
    // leur tarif. La Main d'œuvre (ligne 1) n'apparaît que si elle est
    // non nulle. Si rien n'est rempli, le SMS reste un simple message
    // d'accord, sans détail de prix.
    const pieces = (ticket && ticket.pieces) || [];
    const filled = pieces.filter((p) => p.piece && p.piece.trim() !== "");
    const lines = filled.map((p) => `${p.piece.trim()} : ${Number(p.tarifPiece) || 0} € TTC`);
    const mo1 = Number(pieces[0]?.tarifMo) || 0;
    if (mo1 > 0) lines.push(`Main d'œuvre : ${mo1} € TTC`);
    if (lines.length > 0) {
      const total = Number(pieces[0]?.total) || 0;
      lines.push(`Total : ${total} € TTC`);
      return `Bonjour, voici le détail de la réparation de votre ${nom} :\n${lines.join("\n")}\nVotre accord requis avant intervention.\n${companyPhone} – ${companyName}`;
    }
    return `Bonjour, votre accord est nécessaire avant intervention sur votre ${nom}.\n${companyPhone} – ${companyName}`;
  }
  if (templateKey === "surSiteRecap") {
    // Récapitulatif interne pour l'intervention "Sur site" : uniquement
    // Nom, Téléphone, date, heure et adresse — rien de plus (pas de
    // "Bonjour", pas de nom/téléphone du magasin, ce n'est pas un message
    // destiné au client).
    let dateStr = "";
    let heureStr = "";
    if (ticket && ticket.appelDate) {
      const [y, m, d] = ticket.appelDate.split("-");
      if (y && m && d) dateStr = `${d}/${m}/${y}`;
    }
    if (ticket && ticket.appelHeure) {
      const [h, min] = ticket.appelHeure.split(":");
      if (h && min) heureStr = `${h}h${min}`;
    }
    return `Nom : ${ticket?.nom || ""}\nTéléphone : ${ticket?.telephone || ""}\nDate : ${dateStr}\nHeure : ${heureStr}\nAdresse : ${ticket?.adresse || ""}`;
  }
  if (templateKey === "cartouche") {
    const base = SMS_TEMPLATES.find((t) => t.key === "cartouche").text;
    const lines = pricingLines(ticket);
    const tarif = lines ? `\n${lines.join("\n")}` : "";
    return `${base}${tarif}\n${companyPhone} – ${companyName}`;
  }
  const tpl = SMS_TEMPLATES.find((t) => t.key === templateKey);
  if (!tpl) return "";
  const fem = smsDeviceInfo(ticket).fem;
  let text = tpl.text
    .replace(/\{appareil\}/g, nom)
    .replace(/\{e\}/g, fem ? "e" : "")
    .replace(/\{le\}/g, fem ? "la" : "le")
    .replace(/\{companyPhone\}/g, companyPhone)
    .replace(/\{companyName\}/g, companyName);
  if (tpl.appelOnly) {
    let dateStr = "";
    let heureStr = "";
    if (ticket && ticket.appelDate) {
      const [y, m, d] = ticket.appelDate.split("-");
      if (y && m && d) dateStr = `${d}/${m}/${y}`;
    }
    if (ticket && ticket.appelHeure) {
      const [h, min] = ticket.appelHeure.split(":");
      if (h && min) heureStr = `${h}h${min}`;
    }
    text = text.replace("{date}", dateStr).replace("{heure}", heureStr);
  }
  return text;
}

// ── Verrou de fiche (Android prioritaire) ──────────────────────────
// Une fiche ouverte sur un poste Android est fermée sur les autres postes.
// Les appels échouent silencieusement (aperçu sans serveur) : sans réponse,
// aucun verrou n'est appliqué.
const IS_ANDROID = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent || "");
const CLIENT_ID =
  (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "c" + Math.random().toString(36).slice(2) + Date.now());

async function lockCall(ticketId, acquire) {
  try {
    const r = await fetch("/api/lock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticketId, clientId: CLIENT_ID, android: IS_ANDROID, acquire: !!acquire }),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

function unlockCall(ticketId) {
  try {
    fetch("/api/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticketId, clientId: CLIENT_ID }),
    }).catch(() => {});
  } catch {}
}

function openSms(phone, message) {
  const cleanPhone = String(phone || "").replace(/\s+/g, "");
  const url = `sms:${cleanPhone}?body=${encodeURIComponent(message)}`;
  window.location.href = url;
}

// ── E-mail ──────────────────────────────────────────────────────────
// Mêmes messages et même logique par statut que les SMS, mis en forme en
// e-mail : "Bonjour," puis le texte, puis une signature (nom et téléphone
// du magasin), avec un objet adapté. Ouvre la messagerie du poste via un
// lien mailto: — l'envoi reste toujours manuel.
const EMAIL_EXCLUDED_KEYS = ["messAbs", "surSiteRecap"];

function getEmailTemplatesForStatus(statut, ticket) {
  const keys = SMS_TEMPLATE_KEYS_BY_STATUS[statut] || ["custom"];
  let list = SMS_TEMPLATES.filter((t) => keys.includes(t.key) && !EMAIL_EXCLUDED_KEYS.includes(t.key) && !t.cartoucheOnly);
  if (cartoucheAllowed(statut, ticket)) {
    const cart = SMS_TEMPLATES.find((t) => t.key === "cartouche");
    const customIdx = list.findIndex((t) => t.key === "custom");
    list = customIdx !== -1
      ? [...list.slice(0, customIdx), cart, ...list.slice(customIdx)]
      : [...list, cart];
  }
  return list;
}

function buildEmailMessage(templateKey, customText, config, ticket) {
  const { nom, fem } = smsDeviceInfo(ticket);
  const companyName = (config.companyName || "").trim();
  const companyPhone = (config.companyPhone || "").trim();
  const code = splitNumeroForLabel(ticket && ticket.numero).code;
  const suffix = code ? ` – fiche ${code}` : "";
  const signature = `Cordialement,\n${companyName}\n${companyPhone}`.trim();

  let subject = `Votre ${nom}${suffix}`;
  let core;
  if (templateKey === "custom") {
    core = (customText || "").trim();
  } else if (templateKey === "devis") {
    subject = `Devis de réparation${suffix}`;
    const pieces = (ticket && ticket.pieces) || [];
    const filled = pieces.filter((p) => p.piece && p.piece.trim() !== "");
    const lines = filled.map((p) => `${p.piece.trim()} : ${Number(p.tarifPiece) || 0} € TTC`);
    const mo1 = Number(pieces[0]?.tarifMo) || 0;
    if (mo1 > 0) lines.push(`Main d'œuvre : ${mo1} € TTC`);
    if (lines.length > 0) {
      const total = Number(pieces[0]?.total) || 0;
      lines.push(`Total : ${total} € TTC`);
      core = `Voici le détail de la réparation de votre ${nom} :\n${lines.join("\n")}\n\nVotre accord est requis avant intervention.`;
    } else {
      core = `Votre accord est nécessaire avant intervention sur votre ${nom}.`;
    }
  } else if (templateKey === "cartouche") {
    subject = `Votre ${nom} – cartouches compatibles${suffix}`;
    const base = SMS_TEMPLATES.find((t) => t.key === "cartouche").text.replace(/^Bonjour, /, "");
    const lines = pricingLines(ticket);
    core = base.charAt(0).toUpperCase() + base.slice(1) + (lines ? `\n\n${lines.join("\n")}` : "");
  } else {
    // Texte du SMS correspondant, sans la ligne "nom du magasin" en tête
    // (le nom figure dans la signature) ni le "Bonjour, " d'ouverture.
    let text = buildSmsMessage(templateKey, "", config, ticket);
    if (companyName && text.startsWith(companyName + "\n")) text = text.slice(companyName.length + 1);
    if (text.startsWith("Bonjour, ")) {
      const rest = text.slice("Bonjour, ".length);
      text = rest.charAt(0).toUpperCase() + rest.slice(1);
    }
    core = text;
    if (templateKey === "pret") subject = `Votre ${nom} est prêt${fem ? "e" : ""}${suffix}`;
    else if (templateKey === "pieces") subject = `Votre ${nom} – en attente de pièces${suffix}`;
    else if (templateKey === "rappel") subject = `Votre ${nom} vous attend${suffix}`;
    else if (templateKey === "irreparable") subject = `Votre ${nom} – résultat du diagnostic${suffix}`;
  }
  const body = `Bonjour,\n\n${core}\n\n${signature}`;
  return { subject, body };
}

// Ouvre la messagerie par défaut avec destinataire, objet et texte
// préremplis (via un lien cliqué par programme, plus fiable qu'une
// redirection de la page). Retours à la ligne au format CRLF.
function openEmail(to, subject, body) {
  const url = `mailto:${String(to || "").trim()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\n/g, "\r\n"))}`;
  const a = document.createElement("a");
  a.href = url;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function callPhone(phone) {
  const cleanPhone = String(phone || "").replace(/\s+/g, "");
  window.location.href = `tel:${cleanPhone}`;
}

// Couleur de mise en avant des onglets de filtre (dont "Toutes" et
// "Archivées", qui n'ont pas de couleur de statut propre).
function tabColor(s) {
  if (s === "Toutes") return "var(--amber)";
  if (s === "Archivées") return "var(--text-muted)";
  if (s === "Non réclamé") return "var(--red)";
  if (SERVICE_COLOR[s]) return SERVICE_COLOR[s];
  return STATUT_COLOR[s] || "var(--amber)";
}

// Colore le texte saisi en rouge si "ko" apparaît, en vert si "ok"
// apparaît (recherche insensible à la casse, "ko" prioritaire en cas de
// présence des deux), sinon ne change rien à la couleur par défaut.
function koOkColor(value) {
  const v = String(value || "").toLowerCase();
  if (v.includes("ko")) return "var(--red)";
  if (v.includes("ok")) return "var(--teal)";
  return undefined;
}

const CHECKUP_ITEMS = [
  { key: "nettoyage", label: "Nettoyage" },
  { key: "antivirus", label: "Antivirus" },
  { key: "smart", label: "SMART" },
  { key: "w11", label: "Windows" },
  { key: "winget", label: "Winget" },
  { key: "clone", label: "Clone" },
  { key: "connecteur", label: "Connecteur" },
  { key: "charge", label: "Charge" },
  { key: "chargeurCk", label: "Chargeur" },
  { key: "lcd", label: "Lcd" },
  { key: "hp", label: "HP" },
  { key: "ecouteur", label: "Écouteur" },
  { key: "mic1", label: "Mic 1" },
  { key: "mic2", label: "Mic 2" },
  { key: "camAv", label: "Cam av." },
  { key: "camArr", label: "Cam arr." },
];

// Interventions à prévoir (switches "-" / "à faire" / "OK"), affichées
// à côté du schéma de déverrouillage.
const TASK_ITEMS = [
  { key: "nett", label: "Nettoyage" },
  { key: "antivirus", label: "Antivirus" },
  { key: "installOs", label: "Install Os à préciser" },
  { key: "remplacementDisque", label: "Remplacement disque" },
  { key: "clone", label: "Clone" },
  { key: "password", label: "Password" },
  { key: "lcd", label: "Ecran" },
  { key: "batterie", label: "Batterie" },
  { key: "connecteur", label: "Connecteur" },
  { key: "faceArriere", label: "Face arrière" },
  { key: "ecouteurInterne", label: "Ecouteur interne" },
  { key: "reinitialiser", label: "Réinitialiser" },
  { key: "imprimante", label: "Imprimante à préciser" },
];

// Ces 5 items sont regroupés dans une colonne dédiée, la plus à droite,
// dans cet ordre précis du haut vers le bas.
const RIGHT_COL_KEYS = ["lcd", "batterie", "connecteur", "faceArriere", "ecouteurInterne", "reinitialiser"];
const MAIN_TASK_ITEMS = TASK_ITEMS.filter((t) => !RIGHT_COL_KEYS.includes(t.key));
const RIGHT_COL_TASK_ITEMS = RIGHT_COL_KEYS.map((k) => TASK_ITEMS.find((t) => t.key === k));

// Items dont l'activation ("à faire" ou "OK") affiche un champ de
// précision texte juste en dessous de la grille.
const TASK_DETAIL_KEYS = ["installOs", "imprimante"];

function PatternLock({ value, onChange, readOnly, size = 176, monochrome }) {
  const points = value || [];
  const coords = [
    [1, 1], [2, 1], [3, 1],
    [1, 2], [2, 2], [3, 2],
    [1, 3], [2, 3], [3, 3],
  ];
  const unit = size / 4;
  const pos = (n) => {
    const [cx, cy] = coords[n - 1];
    return [cx * unit, cy * unit];
  };
  const handleClick = (n) => {
    if (readOnly) return;
    if (points.includes(n)) return;
    onChange([...points, n]);
  };
  const pathD = points
    .map((n, i) => {
      const [x, y] = pos(n);
      return `${i === 0 ? "M" : "L"} ${x} ${y}`;
    })
    .join(" ");
  const lineColor = monochrome ? "#000" : "var(--amber)";
  const usedFill = monochrome ? "#000" : "var(--amber)";
  const unusedFill = monochrome ? "#fff" : "var(--graphite-800)";
  const unusedStroke = monochrome ? "#000" : "var(--line)";
  const usedTextFill = monochrome ? "#fff" : "#2A1B04";
  return (
    <div style={{ display: "inline-block" }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ touchAction: "none", display: "block" }}>
        {pathD && (
          <path d={pathD} stroke={lineColor} strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {coords.map((c, i) => {
          const n = i + 1;
          const [x, y] = pos(n);
          const used = points.includes(n);
          const order = points.indexOf(n);
          return (
            <g key={n} onClick={() => handleClick(n)} style={{ cursor: readOnly ? "default" : "pointer" }}>
              <circle
                cx={x}
                cy={y}
                r={unit * 0.32}
                fill={used ? usedFill : unusedFill}
                stroke={used ? usedFill : unusedStroke}
                strokeWidth="1.5"
              />
              {used && (
                <text x={x} y={y + 4} textAnchor="middle" fontSize="11" fill={usedTextFill} fontWeight="600">
                  {order + 1}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {!readOnly && points.length > 0 && (
        <button
          type="button"
          className="sav-btn"
          style={{ marginTop: 10, padding: "6px 12px", fontSize: 12 }}
          onClick={() => onChange([])}
        >
          Effacer le schéma
        </button>
      )}
    </div>
  );
}

function blankTicket() {
  return {
    id: null,
    numero: "",
    statut: "Reçu",
    createdAt: null,
    updatedAt: null,
    restituedAt: null,
    archived: false,
    archivedAt: null,
    appelSmsAt: null,
    attenteRetourAt: null,
    nonReclame: false,
    nonReclameAt: null,
    nonReclameStatut: null,
    reparationValideeParClient: false,
    nom: "",
    telephone: "",
    email: "",
    service: "",
    appelDepartement: "",
    appelDate: "",
    appelHeure: "",
    surSiteType: "",
    adresse: "",
    motDePasse: "",
    codeDeverrouillage: "",
    schema: [],
    ean14: "",
    marqueModele: "",
    imei: "",
    panne: "",
    diagnostic: "",
    accessoires: { sacoche: false, chargeur: false, souris: false, usbWifi: false, autres: false, autresTexte: "" },
    etat: "",
    etatAutresTexte: "",
    remarque: "",
    total: "",
    priseEnCharge: "",
    pieces: [],
    checkup: {},
    taches: {},
    imprimanteDetail: "",
    installOsDetail: "",
    attentePieces: { lignes: [""], remarque: "" },
  };
}

const ARCHIVE_DELAY_MS = 24 * 60 * 60 * 1000; // 24h avant archivage automatique
const DELETE_AFTER_MS = 367 * 24 * 60 * 60 * 1000; // 367 jours avant suppression définitive des archives / des non réclamés
const NON_RECLAME_DELAY_MS = 15 * 24 * 60 * 60 * 1000; // 15 jours en "Appel/SMS" ou "Attente retour client" avant passage en "Non réclamé"

async function loadCounter() {
  try {
    const r = await window.storage.get("sav:counter");
    return r ? parseInt(r.value, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

// Arrondit à 2 décimales en évitant les imprécisions classiques de
// l'arithmétique flottante en JavaScript (ex. 79.90 + 39.90 donnerait
// sinon 119.80000000000001 au lieu de 119.8).
function roundMoney(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Formate la date (venant d'un <input type="date">, format ISO AAAA-MM-JJ)
// et l'heure (<input type="time">, format HH:MM) de l'appel prévu, ex.
// "12/12/26 à 10h20".
function formatAppelDateHeure(dateStr, heureStr) {
  if (!dateStr) return "";
  const [y, m, d] = dateStr.split("-");
  if (!y || !m || !d) return "";
  let out = `${d}/${m}/${y.slice(-2)}`;
  if (heureStr) {
    const [h, min] = heureStr.split(":");
    if (h && min) out += ` à ${h}h${min}`;
  }
  return out;
}

// Vrai si la date/heure d'appel prévue est dépassée de plus de 30
// minutes par rapport à maintenant.
function isAppelOverdue(dateStr, heureStr) {
  if (!dateStr || !heureStr) return false;
  const dt = new Date(`${dateStr}T${heureStr}:00`);
  if (isNaN(dt.getTime())) return false;
  return Date.now() - dt.getTime() > 30 * 60 * 1000;
}

function buildNumero(n) {
  const now = new Date();
  const year = now.getFullYear();
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const yy = String(year).slice(-2);
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");
  return `T-${year}-${String(n).padStart(4, "0")}-${dd}${mm}${yy}-${hh}${min}`;
}

// Découpe le numéro long (T-2026-0001-100826-0821) en un code court
// et une date/heure lisible, pour tenir sur une petite étiquette.
function splitNumeroForLabel(numero) {
  const m = /^T-(\d{4})-(\d{4})-(\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(numero || "");
  if (!m) return { code: numero || "", date: "" };
  const [, year, seq, dd, mm, yy, hh, min] = m;
  return {
    code: `T-${year}-${seq}`,
    date: `${dd}/${mm}/${yy} ${hh}:${min}`,
  };
}

// ── Code-barres EAN-14 (GTIN-14 / ITF-14) ──────────────────────────
function computeGtin14CheckDigit(digits13) {
  let sum = 0;
  for (let i = 0; i < digits13.length; i++) {
    const d = parseInt(digits13[i], 10);
    const posFromRight = digits13.length - 1 - i;
    const weight = posFromRight % 2 === 0 ? 3 : 1;
    sum += d * weight;
  }
  return (10 - (sum % 10)) % 10;
}

function buildEan14(n) {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const seq = String(n).padStart(6, "0").slice(-6);
  const payload13 = `0${yy}${mm}${dd}${seq}`;
  const check = computeGtin14CheckDigit(payload13);
  return payload13 + String(check);
}

const ITF_PATTERNS = {
  "0": "NNWWN", "1": "WNNNW", "2": "NWNNW", "3": "WWNNN", "4": "NNWNW",
  "5": "WNWNN", "6": "NWWNN", "7": "NNNWW", "8": "WNNWN", "9": "NWNWN",
};

function computeItf14Bars(digits14) {
  const WIDE = 2.5;
  const bars = [];
  bars.push({ color: "black", w: 1 });
  bars.push({ color: "white", w: 1 });
  bars.push({ color: "black", w: 1 });
  bars.push({ color: "white", w: 1 });
  for (let i = 0; i < digits14.length; i += 2) {
    const barPattern = ITF_PATTERNS[digits14[i]];
    const spacePattern = ITF_PATTERNS[digits14[i + 1]];
    if (!barPattern || !spacePattern) continue;
    for (let j = 0; j < 5; j++) {
      bars.push({ color: "black", w: barPattern[j] === "W" ? WIDE : 1 });
      bars.push({ color: "white", w: spacePattern[j] === "W" ? WIDE : 1 });
    }
  }
  bars.push({ color: "black", w: WIDE });
  bars.push({ color: "white", w: 1 });
  bars.push({ color: "black", w: 1 });
  return bars;
}

function Barcode({ digits, widthMm = 40, heightMm = 12 }) {
  if (!digits || digits.length !== 14) return null;
  const bars = computeItf14Bars(digits);
  const totalUnits = bars.reduce((s, b) => s + b.w, 0);
  let x = 0;
  const rects = [];
  bars.forEach((b, i) => {
    if (b.color === "black") {
      rects.push(<rect key={i} x={x} y={0} width={b.w} height={100} fill="#000" />);
    }
    x += b.w;
  });
  return (
    <svg
      width={`${widthMm}mm`}
      height={`${heightMm}mm`}
      viewBox={`0 0 ${totalUnits} 100`}
      preserveAspectRatio="none"
      style={{ display: "block" }}
    >
      <rect x="0" y="0" width={totalUnits} height="100" fill="#fff" />
      {rects}
    </svg>
  );
}

// Dessine le code-barres ITF-14 directement dans le PDF (jsPDF), en
// réutilisant le même calcul de barres que le composant SVG Barcode.
function drawBarcodePDF(doc, digits14, x, y, widthMm, heightMm) {
  const bars = computeItf14Bars(digits14);
  const totalUnits = bars.reduce((s, b) => s + b.w, 0);
  const scale = widthMm / totalUnits;
  let cx = x;
  doc.setFillColor(0, 0, 0);
  bars.forEach((b) => {
    const w = b.w * scale;
    if (b.color === "black") {
      doc.rect(cx, y, w, heightMm, "F");
    }
    cx += w;
  });
}

// Génère un vrai fichier PDF téléchargeable pour la fiche : format B5
// (176 × 250 mm), fond transparent, texte entièrement en noir.
// jsPDF est importé dynamiquement ici (au moment de l'impression),
// pas au chargement de l'app, pour garder le bundle initial léger.
async function generateTicketPDF(ticket) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: [176, 250] }); // B5
  const marginX = 14;
  const pageWidth = 176;
  const contentWidth = pageWidth - marginX * 2;
  let y = 16;

  doc.setTextColor(0, 0, 0);
  doc.setDrawColor(0, 0, 0);

  if (ticket.ean14) {
    const barcodeWidthMm = 55;
    const barcodeHeightMm = 14;
    const barcodeX = pageWidth / 2 - barcodeWidthMm / 2;
    const barcodeY = 8;
    drawBarcodePDF(doc, ticket.ean14, barcodeX, barcodeY, barcodeWidthMm, barcodeHeightMm);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(ticket.ean14, pageWidth / 2, barcodeY + barcodeHeightMm + 4, { align: "center" });
    y = barcodeY + barcodeHeightMm + 11;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(`Fiche de prise en charge - ${ticket.numero}`, marginX, y);
  y += 7;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text(`Date : ${new Date(ticket.createdAt || Date.now()).toLocaleDateString("fr-FR")}`, marginX, y);
  y += 8;

  const isFilled = (v) => v !== undefined && v !== null && String(v).trim() !== "";
  const fields = [
    ["Nom", ticket.nom],
    ["Téléphone", ticket.telephone],
    isFilled(ticket.email) ? ["Email", ticket.email] : null,
    isFilled(ticket.motDePasse) ? ["Mot de passe", ticket.motDePasse] : null,
    isFilled(ticket.codeDeverrouillage) ? ["Code déverrouillage", ticket.codeDeverrouillage] : null,
    ["Marque / modèle", ticket.marqueModele],
    ["N° IMEI / Série", ticket.imei],
    ["État du matériel", (ticket.etat || "") + (ticket.etat === "Autres" ? ` (${ticket.etatAutresTexte})` : "")],
    isFilled(ticket.total) ? ["Total", ticket.total] : null,
    isFilled(ticket.priseEnCharge) ? ["Prise en charge à déduire", ticket.priseEnCharge] : null,
  ].filter(Boolean);
  const colWidth = contentWidth / 2;
  doc.setFontSize(9.5);
  fields.forEach(([label, value], i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = marginX + col * colWidth;
    const fy = y + row * 9;
    doc.setFont("helvetica", "bold");
    doc.text(`${label} :`, x, fy);
    doc.setFont("helvetica", "normal");
    doc.text(String(value || "-"), x, fy + 4.2);
  });
  y += Math.ceil(fields.length / 2) * 9 + 4;

  if (ticket.schema && ticket.schema.length > 0) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.text("Schéma de déverrouillage :", marginX, y);
    y += 4;
    const gridSize = 22;
    const dotR = 1.6;
    const coords = [
      [1, 1], [2, 1], [3, 1],
      [1, 2], [2, 2], [3, 2],
      [1, 3], [2, 3], [3, 3],
    ];
    const unit = gridSize / 4;
    const originX = marginX;
    const originY = y;
    const pos = (n) => {
      const [cx, cy] = coords[n - 1];
      return [originX + cx * unit, originY + cy * unit];
    };
    doc.setLineWidth(0.6);
    for (let i = 0; i < ticket.schema.length - 1; i++) {
      const [x1, y1] = pos(ticket.schema[i]);
      const [x2, y2] = pos(ticket.schema[i + 1]);
      doc.line(x1, y1, x2, y2);
    }
    doc.setLineWidth(0.3);
    coords.forEach((c, i) => {
      const n = i + 1;
      const [px, py] = pos(n);
      const used = ticket.schema.includes(n);
      doc.setFillColor(used ? 0 : 255, used ? 0 : 255, used ? 0 : 255);
      doc.circle(px, py, dotR, used ? "FD" : "D");
    });
    y += gridSize + 6;
  }

  const drawBox = (title, text, startY) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.text(title, marginX, startY);
    const lines = doc.splitTextToSize(text || "-", contentWidth - 6);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const boxHeight = Math.max(10, lines.length * 4.2 + 6);
    doc.rect(marginX, startY + 2, contentWidth, boxHeight);
    doc.text(lines, marginX + 3, startY + 7);
    return startY + boxHeight + 8;
  };

  const colW = contentWidth / 3;
  const hasTaches = ticket.taches && Object.keys(ticket.taches).length > 0;
  const hasPanne = ticket.panne && ticket.panne.trim();
  const hasDiagnostic = ticket.diagnostic && ticket.diagnostic.trim();
  const hasAccessoires = ACCESSOIRES.some((a) => ticket.accessoires[a.key]) || ticket.accessoires.autres;
  const hasRemarque = ticket.remarque && ticket.remarque.trim();
  const hasCheckup = ticket.checkup && Object.keys(ticket.checkup).length > 0;

  if (hasTaches) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.text("Interventions à prévoir :", marginX, y);
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    TASK_ITEMS.forEach((t, i) => {
      const col = i % 3;
      const row = Math.floor(i / 3);
      const x = marginX + col * colW;
      const fy = y + row * 5;
      doc.text(`${t.label} : ${ticket.taches[t.key] || "-"}`, x, fy);
    });
    y += Math.ceil(TASK_ITEMS.length / 3) * 5 + 4;

    if (ticket.taches.installOs && ticket.installOsDetail) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(8);
      const lines = doc.splitTextToSize(`Install Os - précision : ${ticket.installOsDetail}`, contentWidth);
      doc.text(lines, marginX, y);
      y += lines.length * 3.2 + 2;
    }
    if (ticket.taches.imprimante && ticket.imprimanteDetail) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(8);
      const lines = doc.splitTextToSize(`Imprimante - précision : ${ticket.imprimanteDetail}`, contentWidth);
      doc.text(lines, marginX, y);
      y += lines.length * 3.2 + 2;
    }
    y += 4;
  }

  if (hasPanne) {
    y = drawBox("Panne constatée", ticket.panne, y);
  }

  if (hasDiagnostic) {
    y = drawBox("Diagnostic / Intervention", ticket.diagnostic, y);
  }

  if (hasAccessoires) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.text("Accessoires :", marginX, y);
    doc.setFont("helvetica", "normal");
    const accessoiresText =
      [
        ...ACCESSOIRES.filter((a) => ticket.accessoires[a.key]).map((a) => a.label),
        ticket.accessoires.autres ? `Autres (${ticket.accessoires.autresTexte})` : null,
      ]
        .filter(Boolean)
        .join(", ") || "-";
    doc.text(doc.splitTextToSize(accessoiresText, contentWidth - 30), marginX + 26, y);
    y += 8;
  }

  if (hasRemarque) {
    y = drawBox("Remarque précision", ticket.remarque, y);
  }

  if (hasCheckup) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.text("Check-up SAV :", marginX, y);
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    CHECKUP_ITEMS.forEach((c, i) => {
      const col = i % 3;
      const row = Math.floor(i / 3);
      const x = marginX + col * colW;
      const fy = y + row * 5;
      doc.text(`${c.label} : ${ticket.checkup[c.key] || "-"}`, x, fy);
    });
    y += Math.ceil(CHECKUP_ITEMS.length / 3) * 5 + 6;
  }

  // ── Pied de page (mentions légales / conditions) ──────────────────
  const footerLines = [
    "Devis et prise en charge : le montant du devis ou des frais de prise en charge sera déduit du montant total de la réparation si celle-ci est effectuée par nos soins.",
    "Données personnelles : nous déclinons toute responsabilité en cas de perte, d'altération ou d'inaccessibilité des données présentes sur l'appareil. Le client est invité à effectuer, dans la mesure du possible, une sauvegarde complète de ses données sur un support externe avant tout dépôt ou envoi de matériel.",
    "Éléments endommagés : lors du démontage, des éléments préalablement fragilisés, usés ou endommagés peuvent être découverts. Nous ne saurions être tenus responsables des dommages ou dysfonctionnements résultant de cet état préexistant. Toute réparation supplémentaire rendue nécessaire fera l'objet d'un devis complémentaire avant intervention.",
    "Imprimantes et consommables compatibles : en cas d'utilisation de consommables compatibles, un jeu de consommables d'origine pourra être installé afin d'effectuer les tests et/ou le diagnostic de l'imprimante. Le coût de ces consommables reste entièrement à la charge du client, quel que soit le résultat des tests ou de la réparation.",
  ];
  doc.setLineWidth(0.3);
  doc.line(marginX, y, marginX + contentWidth, y);
  y += 4;
  doc.setFont("helvetica", "italic");
  doc.setFontSize(6.8);
  footerLines.forEach((line) => {
    const wrapped = doc.splitTextToSize(line, contentWidth);
    doc.text(wrapped, marginX, y);
    y += wrapped.length * 3 + 1.5;
  });

  doc.save(`${ticket.numero}.pdf`);
}

function formatAgo(ts) {
  if (!ts) return "";
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 5) return "à l'instant";
  if (s < 60) return `il y a ${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  return `il y a ${h} h`;
}

// Numéro de version basé sur la date/heure de compilation (injectée par
// vite.config.js au moment de npm run build). Repli sur "dev" si cette
// variable n'existe pas (ex. aperçu hors build Vite).
function getBuildVersion() {
  try {
    // eslint-disable-next-line no-undef
    if (typeof __BUILD_DATE__ !== "undefined") {
      // eslint-disable-next-line no-undef
      const d = new Date(__BUILD_DATE__);
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    }
  } catch {}
  return "dev";
}

export default function App() {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [view, setView] = useState("list");
  const [current, setCurrent] = useState(null);
  const [search, setSearch] = useState("");
  const [statutFilter, setStatutFilter] = useState("Toutes");
  const [collapsedMonths, setCollapsedMonths] = useState({});
  const [collapsedDays, setCollapsedDays] = useState({});
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [saving, setSaving] = useState(false);
  const [nomTouched, setNomTouched] = useState(false);
  const [telephoneTouched, setTelephoneTouched] = useState(false);
  const [serviceTouched, setServiceTouched] = useState(false);
  const [precisionTouched, setPrecisionTouched] = useState(false);
  const [adresseTouched, setAdresseTouched] = useState(false);
  const [adresseSuggestions, setAdresseSuggestions] = useState([]);
  // Vrai uniquement quand l'utilisateur tape réellement dans le champ
  // Adresse — évite de rouvrir les suggestions juste parce qu'on ouvre
  // une fiche qui a déjà une adresse enregistrée.
  const adresseEditedRef = useRef(false);
  const [lastAutoSave, setLastAutoSave] = useState(null);
  const [autoSaving, setAutoSaving] = useState(false);
  const [printMode, setPrintMode] = useState("ticket");
  const [labelPreset, setLabelPreset] = useState("pos80");
  const [labelSize, setLabelSize] = useState({ w: 80, h: 60 });
  const [companyConfig, setCompanyConfig] = useState({ companyName: "", companyPhone: "", returnHomeSeconds: 0, posIp: "" });
  const [companyFormDraft, setCompanyFormDraft] = useState({ companyName: "", companyPhone: "", returnHomeSeconds: 0, posIp: "" });
  const [shopOnly, setShopOnly] = useState(false); // fenêtre ouverte depuis "Magasin" (pas depuis SMS)
  const [posPrinting, setPosPrinting] = useState(false);
  const [notice, setNotice] = useState("");
  const [mailModalOpen, setMailModalOpen] = useState(false);
  const [piecesModalOpen, setPiecesModalOpen] = useState(false);
  const [mailStep, setMailStep] = useState("templates");
  const [mailCustomText, setMailCustomText] = useState("");
  const [smsModalOpen, setSmsModalOpen] = useState(false);
  const [smsStep, setSmsStep] = useState("templates");
  const [smsCustomText, setSmsCustomText] = useState("");
  const [lastSync, setLastSync] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncTick, setSyncTick] = useState(0);

  const loadTickets = useCallback(async (opts = {}) => {
    const { silent = false } = opts;
    if (silent) setSyncing(true);
    try {
      const loaded = [];
      // Une seule requête pour toutes les fiches (serveur récent) ; sinon
      // (ancien serveur, aperçu) une requête par fiche.
      let items = null;
      try {
        items = window.storage.listAll ? await window.storage.listAll("sav:ticket:") : null;
      } catch {}
      if (items) {
        for (const it of items) {
          try {
            if (it && it.value) loaded.push(JSON.parse(it.value));
          } catch {}
        }
      } else {
        const list = await window.storage.list("sav:ticket:");
        const keys = list && list.keys ? list.keys : [];
        for (const k of keys) {
          try {
            const r = await window.storage.get(k);
            if (r && r.value) loaded.push(JSON.parse(r.value));
          } catch {}
        }
      }
      loaded.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      // Archive automatiquement les fiches "Restitué" non supprimées dont
      // le délai de 24h est écoulé depuis le passage à ce statut.
      const now = Date.now();
      const toArchive = loaded.filter(
        (t) => t.statut === "Restitué" && !t.archived && t.restituedAt && now - t.restituedAt >= ARCHIVE_DELAY_MS
      );
      if (toArchive.length > 0) {
        for (const t of toArchive) {
          t.archived = true;
          t.archivedAt = now;
          try {
            await window.storage.set(`sav:ticket:${t.id}`, JSON.stringify(t));
          } catch {}
        }
      }

      // Passe automatiquement en "Non réclamé" les fiches au statut
      // "Appel/SMS" ou "Attente retour client" depuis plus de 15 jours
      // (non archivées, pas déjà marquées). Elles disparaissent alors des
      // onglets normaux. Pour les fiches "Attente retour client" créées
      // avant cette règle (pas d'horodatage), on se base sur la date de
      // dernière modification.
      const toNonReclame = loaded.filter((t) => {
        if (t.archived || t.nonReclame) return false;
        if (t.statut === "Appel/SMS") return t.appelSmsAt && now - t.appelSmsAt >= NON_RECLAME_DELAY_MS;
        if (t.statut === "Attente retour client") {
          const since = t.attenteRetourAt || t.updatedAt || t.createdAt;
          return since && now - since >= NON_RECLAME_DELAY_MS;
        }
        return false;
      });
      if (toNonReclame.length > 0) {
        for (const t of toNonReclame) {
          t.nonReclame = true;
          t.nonReclameAt = now;
          t.nonReclameStatut = t.statut;
          try {
            await window.storage.set(`sav:ticket:${t.id}`, JSON.stringify(t));
          } catch {}
        }
      }

      // Supprime définitivement les fiches archivées depuis plus de 367
      // jours (durée de conservation maximale), et de même pour les
      // fiches "Non réclamé" depuis plus de 367 jours.
      const toDelete = loaded.filter(
        (t) =>
          (t.archived && t.archivedAt && now - t.archivedAt >= DELETE_AFTER_MS) ||
          (t.nonReclame && t.nonReclameAt && now - t.nonReclameAt >= DELETE_AFTER_MS)
      );
      let finalList = loaded;
      if (toDelete.length > 0) {
        for (const t of toDelete) {
          try {
            await window.storage.delete(`sav:ticket:${t.id}`);
          } catch {}
        }
        const deletedIds = new Set(toDelete.map((t) => t.id));
        finalList = loaded.filter((t) => !deletedIds.has(t.id));
      }

      setTickets(finalList);
      setLastSync(Date.now());
      if (!silent) setError("");
    } catch (e) {
      if (!silent) setError("Impossible de charger vos fiches. Réessayez.");
    }
    if (silent) setSyncing(false);
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await loadTickets();
      try {
        const saved = await window.storage.get("sav:labelsize");
        if (saved && saved.value) {
          const parsed = JSON.parse(saved.value);
          if (parsed && parsed.w && parsed.h) {
            setLabelSize({ w: parsed.w, h: parsed.h });
            setLabelPreset(parsed.preset || "custom");
          }
        }
      } catch {}
      try {
        const savedConfig = await window.storage.get("sav:config");
        if (savedConfig && savedConfig.value) {
          const parsed = JSON.parse(savedConfig.value);
          setCompanyConfig({
            companyName: parsed.companyName || "",
            companyPhone: parsed.companyPhone || "",
            returnHomeSeconds: Number(parsed.returnHomeSeconds) || 0,
            posIp: parsed.posIp || "",
          });
        }
      } catch {}
      setLoading(false);
    })();
  }, [loadTickets]);

  // Synchronisation automatique de la liste toutes les 8 secondes,
  // et à chaque fois que l'onglet reprend le focus — pour que les
  // fiches créées ou modifiées sur un autre poste apparaissent sans
  // avoir à recharger la page manuellement.
  useEffect(() => {
    if (view !== "list") return;
    const interval = setInterval(() => {
      loadTickets({ silent: true });
      setSyncTick((t) => t + 1);
    }, 8000);
    const onFocus = () => loadTickets({ silent: true });
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") loadTickets({ silent: true });
    });
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [view, loadTickets]);

  // Force un re-rendu léger toutes les 20s pour rafraîchir le texte
  // "il y a X" sans avoir besoin d'une vraie resynchronisation.
  useEffect(() => {
    const t = setInterval(() => setSyncTick((v) => v + 1), 20000);
    return () => clearInterval(t);
  }, []);

  // Ouverture d'une fiche par lecteur de code-barres : une douchette USB
  // "tape" les chiffres du code très rapidement puis envoie Entrée. On
  // détecte cette frappe rafale (peu importe le champ actif) et on ouvre
  // directement la fiche correspondante si le code EAN-14 est reconnu.
  useEffect(() => {
    if (view !== "list") return;
    let buffer = "";
    let lastTime = 0;
    const handler = (e) => {
      const now = Date.now();
      if (now - lastTime > 300) buffer = "";
      lastTime = now;
      if (e.key === "Enter") {
        const code = buffer.trim();
        buffer = "";
        if (/^\d{14}$/.test(code)) {
          const match = tickets.find((t) => t.ean14 === code);
          if (match) {
            e.preventDefault();
            openEdit(match);
          } else {
            setError(`Aucune fiche ne correspond au code scanné (${code}).`);
          }
        }
        return;
      }
      if (e.key.length === 1) buffer += e.key;
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [view, tickets]);

  const filtered = useMemo(() => {
    let list;
    if (statutFilter === "Archivées") {
      list = tickets.filter((t) => t.archived);
    } else if (statutFilter === "Non réclamé") {
      list = tickets.filter((t) => t.nonReclame);
    } else if (SERVICES.includes(statutFilter)) {
      list = tickets.filter((t) => !t.archived && !t.nonReclame && matchesService(t, statutFilter));
    } else {
      list = tickets.filter((t) => !t.archived && !t.nonReclame);
      if (statutFilter !== "Toutes") list = list.filter((t) => t.statut === statutFilter);
    }
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((t) =>
        [t.nom, t.marqueModele, t.telephone, t.imei, t.numero].filter(Boolean).some((f) => f.toLowerCase().includes(q))
      );
    }
    // Tri alphabétique par nom pour tous les onglets (utilisé comme tri
    // secondaire à l'intérieur de chaque jour dans le classement mois/jour
    // ci-dessous).
    list = list.slice().sort((a, b) => (a.nom || "").localeCompare(b.nom || "", "fr", { sensitivity: "base" }));
    return list;
  }, [tickets, search, statutFilter]);

  // Classement par mois puis par jour, du plus récent au plus ancien, pour
  // tous les onglets. La date de référence dépend de l'onglet : date
  // d'archivage pour "Archivées", date de passage en "Non réclamé" pour
  // "Non réclamé", et date de création de la fiche (prise en charge) pour
  // tous les autres. À l'intérieur d'un même jour, les fiches restent
  // triées par ordre alphabétique du nom.
  const dateGroups = useMemo(() => {
    const dateField =
      statutFilter === "Archivées" ? "archivedAt" : statutFilter === "Non réclamé" ? "nonReclameAt" : "createdAt";
    const months = {};
    filtered.forEach((t) => {
      const d = new Date(t[dateField] || t.updatedAt || t.createdAt || Date.now());
      const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const dayKey = `${monthKey}-${String(d.getDate()).padStart(2, "0")}`;
      if (!months[monthKey]) {
        const label = d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
        months[monthKey] = { label: label.charAt(0).toUpperCase() + label.slice(1), days: {} };
      }
      if (!months[monthKey].days[dayKey]) {
        const label = d.toLocaleDateString("fr-FR", { day: "2-digit", month: "long" });
        months[monthKey].days[dayKey] = { label, tickets: [] };
      }
      months[monthKey].days[dayKey].tickets.push(t);
    });
    const monthKeys = Object.keys(months).sort((a, b) => b.localeCompare(a));
    return monthKeys.map((mk) => {
      const dayKeys = Object.keys(months[mk].days).sort((a, b) => b.localeCompare(a));
      return {
        key: mk,
        label: months[mk].label,
        days: dayKeys.map((dk) => ({ key: dk, label: months[mk].days[dk].label, tickets: months[mk].days[dk].tickets })),
      };
    });
  }, [filtered, statutFilter]);

  const counts = useMemo(() => {
    const active = tickets.filter((t) => !t.archived && !t.nonReclame);
    const c = { Toutes: active.length };
    STATUTS.forEach((s) => (c[s] = active.filter((t) => t.statut === s).length));
    SERVICES.forEach((s) => (c[s] = active.filter((t) => matchesService(t, s)).length));
    c["Archivées"] = tickets.filter((t) => t.archived).length;
    c["Non réclamé"] = tickets.filter((t) => t.nonReclame).length;
    return c;
  }, [tickets]);

  const openNew = useCallback(async () => {
    const n = (await loadCounter()) + 1;
    const t = blankTicket();
    t.numero = buildNumero(n);
    t.ean14 = buildEan14(n);
    t._counterVal = n;
    setCurrent(t);
    setNomTouched(false);
    setTelephoneTouched(false);
    setServiceTouched(false);
    setPrecisionTouched(false);
    setAdresseTouched(false);
    setAdresseSuggestions([]);
    adresseEditedRef.current = false;
    setLastAutoSave(null);
    setView("edit");
  }, []);

  const openEdit = async (ticket) => {
    if (ticket && ticket.id) {
      const r = await lockCall(ticket.id, true);
      if (r && r.locked) {
        setError("Cette fiche est ouverte sur Android. Réessayez dans un instant.");
        setTimeout(() => setError(""), 5000);
        return;
      }
      if (r && r.others) {
        // Laisse aux autres postes le temps d'enregistrer et de fermer la
        // fiche, puis relit la version à jour.
        setNotice("Fermeture de la fiche sur l'autre poste…");
        await new Promise((res) => setTimeout(res, 6500));
        try {
          const fresh = await window.storage.get(`sav:ticket:${ticket.id}`);
          if (fresh && fresh.value) ticket = JSON.parse(fresh.value);
        } catch {}
        setNotice("");
      }
    }
    openedSnapshotRef.current = JSON.stringify(ticket);
    setCurrent(JSON.parse(JSON.stringify(ticket)));
    setNomTouched(false);
    setTelephoneTouched(false);
    setServiceTouched(false);
    setPrecisionTouched(false);
    setAdresseTouched(false);
    setAdresseSuggestions([]);
    adresseEditedRef.current = false;
    setLastAutoSave(null);
    setView("edit");
  };

  const openedSnapshotRef = useRef("");
  const backToList = () => {
    if (current && current.id) unlockCall(current.id);
    setView("list");
    setCurrent(null);
    setNomTouched(false);
    setTelephoneTouched(false);
    setServiceTouched(false);
    setPrecisionTouched(false);
    setAdresseTouched(false);
    setAdresseSuggestions([]);
    adresseEditedRef.current = false;
    setLastAutoSave(null);
  };

  // Signal de présence toutes les 5 s tant qu'une fiche existante est
  // ouverte. Si un poste Android a pris la fiche, on enregistre les
  // modifications éventuelles puis on revient à la liste.
  const openId = view === "edit" && current ? current.id : null;
  useEffect(() => {
    if (!openId) return;
    let stopped = false;
    const beat = async () => {
      const r = await lockCall(openId, false);
      if (stopped || !r || !r.locked) return;
      stopped = true;
      const cur = currentRef.current;
      try {
        if (cur && JSON.stringify(cur) !== openedSnapshotRef.current) await persistTicketRef.current(cur);
      } catch {}
      backToListRef.current();
      setNotice(`Fiche enregistrée et fermée : elle vient d'être ouverte sur ${r.byAndroid ? "Android" : "un autre poste"}.`);
      setTimeout(() => setNotice(""), 8000);
    };
    beat();
    const t = setInterval(beat, 5000);
    return () => { stopped = true; clearInterval(t); };
  }, [openId]);

  // Logique de sauvegarde partagée entre l'enregistrement manuel et la
  // sauvegarde automatique silencieuse. Ne dépend pas du state `current`
  // pour éviter les problèmes de fermeture obsolète (closure) dans
  // l'intervalle de sauvegarde automatique.
  const persistTicket = useCallback(async (ticketData) => {
    const isNew = !ticketData.id;
    const id = ticketData.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    const toSave = { ...ticketData, id, updatedAt: now, createdAt: ticketData.createdAt || now };
    // Horodate le passage au statut "Restitué" (point de départ du délai
    // de 24h avant archivage automatique). Si le statut change à nouveau,
    // on annule l'archivage programmé.
    const wasNonReclame = !!ticketData.nonReclame;
    if (toSave.statut === "Restitué") {
      if (!toSave.restituedAt) toSave.restituedAt = now;
      // Si la fiche était "Non réclamé" et repasse directement à
      // "Restitué", elle est archivée immédiatement (à la date du jour),
      // sans attendre le délai normal de 24h.
      if (wasNonReclame) {
        toSave.archived = true;
        toSave.archivedAt = now;
      }
    } else {
      toSave.restituedAt = null;
      toSave.archived = false;
      toSave.archivedAt = null;
    }
    // Horodate le passage au statut "Appel/SMS" (point de départ du délai
    // de 15 jours avant passage automatique en "Non réclamé"). Si le
    // statut change à nouveau, le délai est annulé et repartira de zéro
    // s'il repasse un jour en "Appel/SMS".
    if (toSave.statut === "Appel/SMS") {
      if (!toSave.appelSmsAt) toSave.appelSmsAt = now;
    } else {
      toSave.appelSmsAt = null;
    }
    // Même principe pour "Attente retour client" (15 jours avant passage
    // automatique en "Non réclamé").
    if (toSave.statut === "Attente retour client") {
      if (!toSave.attenteRetourAt) toSave.attenteRetourAt = now;
    } else {
      toSave.attenteRetourAt = null;
    }
    // Dès que le statut change par rapport à celui qui a provoqué le
    // passage en "Non réclamé" (Appel/SMS ou Attente retour client), la
    // fiche redevient visible normalement : on annule son statut
    // "Non réclamé". (Anciennes fiches sans mémo : Appel/SMS.)
    if (toSave.nonReclame && toSave.statut !== (toSave.nonReclameStatut || "Appel/SMS")) {
      toSave.nonReclame = false;
      toSave.nonReclameAt = null;
      toSave.nonReclameStatut = null;
    }
    // Particularité "Sur site" : le statut "Prêt" archive la fiche
    // immédiatement (appliqué après les règles ci-dessus pour ne pas être
    // écrasé par la remise à zéro de "archived" liée au statut).
    if (toSave.service === "Sur site" && toSave.statut === "Prêt") {
      toSave.archived = true;
      toSave.archivedAt = now;
    }
    delete toSave._counterVal;
    await window.storage.set(`sav:ticket:${id}`, JSON.stringify(toSave));
    if (isNew && ticketData._counterVal) {
      await window.storage.set("sav:counter", String(ticketData._counterVal));
    }
    setTickets((prev) => {
      const others = prev.filter((t) => t.id !== id);
      return [toSave, ...others].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    });
    return toSave;
  }, []);
  const persistTicketRef = useRef(null);
  persistTicketRef.current = persistTicket;
  const backToListRef = useRef(null);
  backToListRef.current = backToList;

  const saveTicket = async () => {
    if (!current) return;
    if (!current.nom.trim()) {
      setNomTouched(true);
      setError("Le nom du client est requis.");
      return;
    }
    if (!current.telephone.trim()) {
      setTelephoneTouched(true);
      setError("Le téléphone du client est requis.");
      return;
    }
    if (!current.service) {
      setServiceTouched(true);
      setError("Le service est requis.");
      return;
    }
    {
      const mp = missingPrecision(current);
      if (mp) {
        setPrecisionTouched(true);
        setError(`Précisez l'intervention « ${mp} » (obligatoire quand elle est à faire).`);
        return;
      }
    }
    setError("");
    setSaving(true);
    try {
      await persistTicket(current);
      backToList();
    } catch (e) {
      setError("Échec de l'enregistrement. Réessayez.");
    }
    setSaving(false);
  };

  // Impression directe de l'étiquette sur l'imprimante POS80 (réseau) :
  // enregistre d'abord la fiche (mêmes contrôles que "Enregistrer"), puis
  // demande au serveur d'envoyer l'étiquette à l'imprimante. On reste sur
  // la fiche. Si l'impression échoue, la fiche reste enregistrée.
  const printPos80 = async () => {
    if (!current || posPrinting || !companyConfig.posIp) return;
    if (!current.nom.trim()) {
      setNomTouched(true);
      setError("Le nom du client est requis.");
      return;
    }
    if (!current.telephone.trim()) {
      setTelephoneTouched(true);
      setError("Le téléphone du client est requis.");
      return;
    }
    if (!current.service) {
      setServiceTouched(true);
      setError("Le service est requis.");
      return;
    }
    {
      const mp = missingPrecision(current);
      if (mp) {
        setPrecisionTouched(true);
        setError(`Précisez l'intervention « ${mp} » (obligatoire quand elle est à faire).`);
        return;
      }
    }
    setError("");
    setNotice("");
    setPosPrinting(true);
    let saved;
    try {
      saved = await persistTicket(current);
      setCurrent((prevCur) =>
        prevCur && !prevCur.id ? { ...prevCur, id: saved.id, createdAt: saved.createdAt } : prevCur
      );
      setLastAutoSave(Date.now());
    } catch {
      setError("Échec de l'enregistrement. Réessayez.");
      setPosPrinting(false);
      return;
    }
    try {
      const { code, date } = splitNumeroForLabel(saved.numero);
      const res = await fetch("/api/print", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ip: companyConfig.posIp,
          label: {
            code,
            date,
            nom: saved.nom,
            modele: saved.marqueModele,
            service: saved.service === "Appeler le client" ? saved.appelDepartement : saved.service,
            ean14: saved.ean14,
          },
        }),
      });
      if (!res.ok) {
        let code = "";
        try {
          code = (await res.json()).error || "";
        } catch {}
        const err = new Error(code || `http_${res.status}`);
        err.status = res.status;
        err.code = code;
        throw err;
      }
      setNotice("Étiquette envoyée à l'imprimante POS80.");
      setTimeout(() => setNotice(""), 5000);
    } catch (e) {
      const ip = companyConfig.posIp;
      let why;
      if (e && e.code === "imprimante_injoignable") {
        why = `le serveur n'arrive pas à joindre l'imprimante à l'adresse ${ip} (port 9100). Vérifiez l'adresse IP, que l'imprimante est allumée, branchée au réseau et qu'aucun autre poste ne la monopolise.`;
      } else if (e && e.code === "ip_invalide") {
        why = `l'adresse ${ip} n'est pas acceptée (réseau local uniquement : 192.168.x.x, 10.x.x.x ou 172.16 à 31.x.x). Corrigez-la dans les informations du magasin (Alt+M puis S).`;
      } else if (e && (e.status === 404 || e.status === 405)) {
        why = "le serveur n'est pas à jour (route d'impression absente). Relancez ./deploy.sh ou « pm2 restart atelier-sav » sur le serveur.";
      } else if (e && e.status) {
        why = `le serveur a répondu avec une erreur (${e.status}).`;
      } else {
        why = "le serveur Atelier SAV ne répond pas. Vérifiez la connexion au réseau.";
      }
      setError("Fiche enregistrée, mais l'impression POS80 a échoué : " + why);
    }
    setPosPrinting(false);
  };

  // Sauvegarde automatique silencieuse toutes les 20 secondes pendant
  // l'édition d'une fiche — uniquement si les champs obligatoires (Nom,
  // Téléphone) sont remplis. Sinon, ne rien faire (pas d'enregistrement,
  // pas d'erreur affichée).
  const currentRef = useRef(current);
  useEffect(() => {
    currentRef.current = current;
  }, [current]);

  // Autocomplétion d'adresse via la Base Adresse Nationale (IGN / État
  // français, api-adresse.data.gouv.fr — publique, sans clé). Propose des
  // suggestions mais n'empêche jamais de continuer à taper librement.
  useEffect(() => {
    if (view !== "edit" || !current || current.service !== "Sur site" || !adresseEditedRef.current) {
      setAdresseSuggestions([]);
      return;
    }
    const q = (current.adresse || "").trim();
    if (q.length < 3) {
      setAdresseSuggestions([]);
      return;
    }
    let cancelled = false;
    const timeout = setTimeout(async () => {
      try {
        const res = await fetch(`https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(q)}&limit=5`);
        const data = await res.json();
        if (!cancelled) setAdresseSuggestions((data && data.features) || []);
      } catch {
        if (!cancelled) setAdresseSuggestions([]);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [current?.adresse, current?.service, view]);

  useEffect(() => {
    if (view !== "edit") return;
    const interval = setInterval(async () => {
      const c = currentRef.current;
      if (!c) return;
      const nomOk = c.nom && c.nom.trim();
      const telOk = c.telephone && c.telephone.trim();
      const serviceOk = !!c.service;
      if (!nomOk || !telOk || !serviceOk) return; // champs obligatoires manquants : on ne fait rien
      setAutoSaving(true);
      try {
        const saved = await persistTicket(c);
        // Si c'était une nouvelle fiche (pas encore d'id), on reporte l'id
        // généré sur `current` pour que les sauvegardes suivantes mettent
        // à jour la même fiche au lieu d'en créer une nouvelle à chaque fois.
        if (!c.id) {
          setCurrent((prevCur) =>
            prevCur && !prevCur.id ? { ...prevCur, id: saved.id, createdAt: saved.createdAt } : prevCur
          );
        }
        setLastAutoSave(Date.now());
      } catch {
        // Sauvegarde automatique silencieuse : on ignore l'échec ici,
        // l'enregistrement manuel restera disponible et affichera l'erreur.
      }
      setAutoSaving(false);
    }, 20000);
    return () => clearInterval(interval);
  }, [view, persistTicket]);

  // Enregistrement automatique ("Retour à l'accueil") après un délai
  // d'inactivité configurable (0 = désactivé, réglable depuis la fenêtre
  // SMS avec le nom/téléphone du magasin) — équivalent à un clic sur
  // "Enregistrer" : valide les champs obligatoires, sauvegarde, puis
  // retourne à la liste. Le minuteur repart de zéro à chaque modification
  // de `current`, donc il ne se déclenche que si la fiche reste vraiment
  // inactive (pas juste au bout du délai depuis l'ouverture).
  useEffect(() => {
    if (view !== "edit" || !current) return;
    const delaySeconds = Number(companyConfig.returnHomeSeconds) || 0;
    if (delaySeconds <= 0) return;
    const timeout = setTimeout(() => {
      saveTicket();
    }, delaySeconds * 1000);
    return () => clearTimeout(timeout);
  }, [current, view, companyConfig.returnHomeSeconds]);

  const deleteTicket = async (id) => {
    try {
      await window.storage.delete(`sav:ticket:${id}`);
      setTickets((prev) => prev.filter((t) => t.id !== id));
      setConfirmDelete(null);
      if (current && current.id === id) backToList();
    } catch (e) {
      setError("Échec de la suppression. Réessayez.");
    }
  };

  const unarchiveTicket = async (ticket) => {
    try {
      const now = Date.now();
      // Réinitialise le délai de 24h : la fiche ne se ré-archivera pas
      // immédiatement, mais reprendra le compte à rebours si elle reste
      // au statut "Restitué".
      const updated = { ...ticket, archived: false, archivedAt: null, restituedAt: now };
      await window.storage.set(`sav:ticket:${ticket.id}`, JSON.stringify(updated));
      setTickets((prev) => prev.map((t) => (t.id === ticket.id ? updated : t)));
      if (current && current.id === ticket.id) setCurrent(updated);
    } catch (e) {
      setError("Échec de la désarchivation. Réessayez.");
    }
  };

  const archiveTicket = async (ticket) => {
    try {
      const now = Date.now();
      const updated = { ...ticket, archived: true, archivedAt: now };
      await window.storage.set(`sav:ticket:${ticket.id}`, JSON.stringify(updated));
      setTickets((prev) => prev.map((t) => (t.id === ticket.id ? updated : t)));
      if (current && current.id === ticket.id) backToList();
    } catch (e) {
      setError("Échec de l'archivage. Réessayez.");
    }
  };

  const update = (patch) => setCurrent((c) => ({ ...c, ...patch }));
  // Changement de statut : la fiche est enregistrée automatiquement, sans
  // quitter la fiche (comme pour l'impression POS80). Pas d'enregistrement
  // automatique pour une fiche pas encore créée. Si Nom / Téléphone / Service
  // ou un "Préciser" obligatoire manque, le statut change à l'écran mais
  // n'est pas enregistré : un message l'indique.
  const changeStatut = async (patch) => {
    const updated = { ...current, ...patch };
    update(patch);
    if (!current || !current.id) return;
    if (!updated.nom.trim() || !updated.telephone.trim() || !updated.service) {
      setError("Statut non enregistré : le nom, le téléphone et le service du client sont requis.");
      return;
    }
    const mp = missingPrecision(updated);
    if (mp) {
      setPrecisionTouched(true);
      setError(`Statut non enregistré : précisez l'intervention « ${mp} » (obligatoire quand elle est à faire).`);
      return;
    }
    try {
      const saved = await persistTicket(updated);
      // Récupère les champs calculés à l'enregistrement (dates, archivage,
      // Non réclamé…) sans écraser une modification plus récente.
      const keys = ["id", "createdAt", "updatedAt", "restituedAt", "archived", "archivedAt", "appelSmsAt", "attenteRetourAt", "nonReclame", "nonReclameAt", "nonReclameStatut"];
      setCurrent((c) => {
        if (!c || c.id !== saved.id || c.statut !== saved.statut) return c;
        const merged = { ...c };
        for (const k of keys) merged[k] = saved[k];
        return merged;
      });
      setNotice(`Statut « ${updated.service === "Sur site" && updated.statut === "Prêt" ? "Effectué" : updated.statut} » enregistré.`);
      setTimeout(() => setNotice(""), 3000);
    } catch {
      setError("Échec de l'enregistrement du statut. Réessayez.");
    }
  };
  const updateAcc = (patch) => setCurrent((c) => ({ ...c, accessoires: { ...c.accessoires, ...patch } }));
  const addPieceRow = () => {
    setCurrent((c) => {
      const pieces = c.pieces || [];
      if (pieces.length >= 10) return c;
      return { ...c, pieces: [...pieces, { piece: "", tarifPiece: 0, tarifMo: 0, total: 0 }] };
    });
  };
  const updatePieceRow = (idx, patch) => {
    setCurrent((c) => {
      const pieces = (c.pieces || []).map((p, i) => (i === idx ? { ...p, ...patch } : p));
      // Total (ligne 1) recalculé automatiquement à chaque changement :
      // somme de tous les Tarif pièce (lignes 1 à 10) + Main d'œuvre
      // (ligne 1 uniquement, les autres lignes n'en ont pas).
      const sumTarifPieces = pieces.reduce((acc, p) => acc + (Number(p.tarifPiece) || 0), 0);
      const mo1 = Number(pieces[0]?.tarifMo) || 0;
      if (pieces[0]) pieces[0] = { ...pieces[0], total: roundMoney(sumTarifPieces + mo1) };
      return { ...c, pieces };
    });
  };
  const removePieceRow = (idx) => {
    setCurrent((c) => {
      const pieces = (c.pieces || []).filter((_, i) => i !== idx);
      const sumTarifPieces = pieces.reduce((acc, p) => acc + (Number(p.tarifPiece) || 0), 0);
      const mo1 = Number(pieces[0]?.tarifMo) || 0;
      if (pieces[0]) pieces[0] = { ...pieces[0], total: roundMoney(sumTarifPieces + mo1) };
      return { ...c, pieces };
    });
  };
  // Install Os / Imprimante "à faire" : la zone "Préciser" est obligatoire.
  const installOsInvalid = precisionTouched && !!current && current.taches.installOs === "à faire" && !(current.installOsDetail || "").trim();
  const imprimanteInvalid = precisionTouched && !!current && current.taches.imprimante === "à faire" && !(current.imprimanteDetail || "").trim();
  const nomInvalid = nomTouched && current && !current.nom.trim();
  const telephoneInvalid = telephoneTouched && current && !current.telephone.trim();
  const serviceInvalid = serviceTouched && current && !current.service;
  const adresseInvalid =
    adresseTouched && current && current.service === "Sur site" && !current.adresse.trim();
  const cycleCheck = (key) => {
    setCurrent((c) => {
      const cur = c.checkup[key];
      const next = cur === undefined ? "OK" : cur === "OK" ? "KO" : undefined;
      const checkup = { ...c.checkup };
      if (next === undefined) delete checkup[key];
      else checkup[key] = next;
      return { ...c, checkup };
    });
  };

  const cycleTache = (key) => {
    setCurrent((c) => {
      const cur = c.taches[key];
      const next = cur === undefined ? "à faire" : cur === "à faire" ? "OK" : undefined;
      const taches = { ...c.taches };
      if (next === undefined) delete taches[key];
      else taches[key] = next;
      return { ...c, taches };
    });
  };

  const doPrint = async (ticket) => {
    try {
      await generateTicketPDF(ticket);
    } catch (e) {
      console.error("Erreur génération PDF :", e);
      setError(`Échec de la génération du PDF : ${e.message || e}`);
    }
  };

  const doPrintLabel = (ticket) => {
    setCurrent(ticket);
    setPrintMode("label");
    setTimeout(() => window.print(), 60);
  };

  const applyLabelPreset = (id) => {
    setLabelPreset(id);
    const preset = LABEL_PRESETS.find((p) => p.id === id);
    if (preset && preset.w) {
      const size = { w: preset.w, h: preset.h };
      setLabelSize(size);
      window.storage.set("sav:labelsize", JSON.stringify({ ...size, preset: id })).catch(() => {});
    }
  };

  const applyCustomLabelSize = (dims) => {
    setLabelSize(dims);
    window.storage.set("sav:labelsize", JSON.stringify({ ...dims, preset: "custom" })).catch(() => {});
  };

  const openSmsModal = () => {
    setCompanyFormDraft(companyConfig);
    setSmsCustomText("");
    setShopOnly(false);
    setSmsStep(companyConfig.companyName && companyConfig.companyPhone ? "templates" : "setup");
    setSmsModalOpen(true);
  };

  // Ouvre la fenêtre des informations du magasin sans passer par le
  // bouton SMS (réservé à Android) — utile sur PC pour régler l'IP POS80.
  const openShopSettings = () => {
    setCompanyFormDraft(companyConfig);
    setShopOnly(true);
    setSmsStep("setup");
    setSmsModalOpen(true);
  };

  // E-mail au client : ouvre le choix du message. Si le nom ou le
  // téléphone du magasin ne sont pas encore renseignés (signature), on
  // ouvre d'abord la fenêtre des informations du magasin.
  const openMailModal = () => {
    if (!companyConfig.companyName || !companyConfig.companyPhone) {
      setError("Renseignez d'abord le nom et le téléphone du magasin (ils servent de signature), puis cliquez de nouveau sur l'enveloppe.");
      openShopSettings();
      return;
    }
    setError("");
    setMailCustomText("");
    setMailStep("templates");
    setMailModalOpen(true);
  };

  const sendEmailTemplate = async (key, customText = "") => {
    if (key === "custom" && !customText) {
      setMailStep("custom");
      return;
    }
    const { subject, body } = buildEmailMessage(key, customText, companyConfig, current);
    setMailModalOpen(false);
    const tpl = SMS_TEMPLATES.find((t) => t.key === key);
    await logSms(tpl ? tpl.label : key, {}, "E-mail");
    openEmail(current.email, subject, body);
  };

  // Raccourci Alt + M puis N : enregistre la fiche et la passe aussitôt en
  // "Non réclamé" (statut conservé), puis retourne à la liste. Pas de
  // confirmation. Elle redevient visible normalement dès que son statut
  // change (voir persistTicket). Refusé pour une fiche déjà restituée ou
  // archivée (elle suit son propre circuit d'archivage).
  const markNonReclame = async () => {
    if (!current || view !== "edit" || saving) return;
    if (current.nonReclame) {
      setNotice("Cette fiche est déjà en Non réclamé.");
      setTimeout(() => setNotice(""), 5000);
      return;
    }
    if (current.statut === "Restitué" || current.archived || (current.service === "Sur site" && current.statut === "Prêt")) {
      setError("Une fiche restituée ou archivée ne peut pas passer en Non réclamé.");
      return;
    }
    if (!current.nom.trim()) {
      setNomTouched(true);
      setError("Le nom du client est requis.");
      return;
    }
    if (!current.telephone.trim()) {
      setTelephoneTouched(true);
      setError("Le téléphone du client est requis.");
      return;
    }
    if (!current.service) {
      setServiceTouched(true);
      setError("Le service est requis.");
      return;
    }
    {
      const mp = missingPrecision(current);
      if (mp) {
        setPrecisionTouched(true);
        setError(`Précisez l'intervention « ${mp} » (obligatoire quand elle est à faire).`);
        return;
      }
    }
    setError("");
    setNotice("");
    setSaving(true);
    try {
      const saved = await persistTicket({
        ...current,
        nonReclame: true,
        nonReclameAt: Date.now(),
        nonReclameStatut: current.statut,
      });
      const code = splitNumeroForLabel(saved.numero).code;
      backToList();
      setNotice(`Fiche ${code} passée en Non réclamé.`);
      setTimeout(() => setNotice(""), 6000);
    } catch {
      setError("Échec de l'enregistrement. Réessayez.");
    }
    setSaving(false);
  };
  const markNonReclameRef = useRef(null);
  markNonReclameRef.current = markNonReclame;

  // Raccourcis clavier : Alt + M puis S (dans les 2 secondes) ouvre la fenêtre
  // des informations du magasin, depuis n'importe quel écran ; Alt + M puis N
  // passe la fiche ouverte en Non réclamé. Échap ferme les fenêtres.
  const openShopRef = useRef(null);
  openShopRef.current = openShopSettings;
  useEffect(() => {
    let lastM = 0;
    const onKey = (e) => {
      if (e.key === "Escape") {
        setSmsModalOpen(false);
        setMailModalOpen(false);
        setPiecesModalOpen(false);
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const k = (e.key || "").toLowerCase();
      if (k === "m") {
        lastM = Date.now();
        e.preventDefault();
      } else if (k === "s" && Date.now() - lastM < 2000) {
        lastM = 0;
        e.preventDefault();
        if (openShopRef.current) openShopRef.current();
      } else if (k === "n" && Date.now() - lastM < 2000) {
        lastM = 0;
        e.preventDefault();
        if (markNonReclameRef.current) markNonReclameRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const saveCompanyConfig = async () => {
    const cfg = {
      companyName: companyFormDraft.companyName.trim(),
      companyPhone: companyFormDraft.companyPhone.trim(),
      returnHomeSeconds: Number(companyFormDraft.returnHomeSeconds) || 0,
      posIp: (companyFormDraft.posIp || "").trim(),
    };
    if (!cfg.companyName || !cfg.companyPhone) return;
    if (cfg.posIp && !isValidPrinterIp(cfg.posIp)) return;
    try {
      await window.storage.set("sav:config", JSON.stringify(cfg));
      setCompanyConfig(cfg);
      if (shopOnly) {
        setShopOnly(false);
        setSmsModalOpen(false);
      } else {
        setSmsStep("templates");
      }
    } catch {
      setError("Échec de l'enregistrement des informations du magasin. Réessayez.");
    }
  };

  // Ajoute dans "Remarque additionnelle" une ligne « JJ/MM/AAAA HH:MM – SMS :
  // type » (ou « E-mail : type ») à chaque SMS ou e-mail ouvert pour le client, et enregistre tout de suite la
  // fiche (si elle existe déjà) pour ne pas perdre la trace. On ne peut pas
  // savoir si le SMS a réellement été envoyé depuis l'application de SMS :
  // la ligne est écrite au moment où elle s'ouvre.
  const logSms = (label, extra = {}, canal = "SMS") => {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const line = `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())} – ${canal} : ${label}`;
    const base = (current.remarque || "").trimEnd();
    const updated = { ...current, ...extra, remarque: base ? `${base}\n${line}` : line };
    update({ ...extra, remarque: updated.remarque });
    return savePromptly(updated);
  };

  // Enregistre la fiche AVANT d'ouvrir l'application SMS / la messagerie :
  // sur Android, l'ouverture de l'application SMS met le navigateur en
  // arrière-plan et peut interrompre un enregistrement encore en cours. On
  // n'attend pas plus de 4 s pour ne jamais bloquer l'envoi du message.
  const savePromptly = async (ticketData) => {
    if (!ticketData.id) return;
    try {
      await Promise.race([persistTicket(ticketData), new Promise((res) => setTimeout(res, 4000))]);
    } catch {}
  };

  const sendSmsTemplate = async (key) => {
    if (key === "custom") {
      setSmsStep("custom");
      return;
    }
    const message = buildSmsMessage(key, "", companyConfig, current);
    const phone = key === "surSiteRecap" ? "" : current.telephone;
    setSmsModalOpen(false);
    // Choisir "Appareil prêt" alors que la fiche est au statut "Prêt" la
    // fait automatiquement basculer en "Appel/SMS", ENREGISTRÉ tout de
    // suite (sans attendre un clic sur Enregistrer) avant l'ouverture de
    // l'application SMS.
    const extra = key === "pret" && current.statut === "Prêt" ? { statut: "Appel/SMS" } : {};
    // "Récap Sur site" n'est pas destiné au client : on ouvre l'app SMS
    // sans destinataire pré-rempli, à choisir soi-même, sans trace.
    if (key === "surSiteRecap") {
      if (extra.statut) {
        update(extra);
        await savePromptly({ ...current, ...extra });
      }
      openSms(phone, message);
      return;
    }
    const tpl = SMS_TEMPLATES.find((t) => t.key === key);
    await logSms(tpl ? tpl.label : key, extra);
    openSms(phone, message);
  };

  const callClientNow = () => {
    callPhone(current.telephone);
    setSmsModalOpen(false);
  };

  const sendCustomSms = async () => {
    const message = buildSmsMessage("custom", smsCustomText, companyConfig);
    setSmsModalOpen(false);
    await logSms("Message personnalisé");
    openSms(current.telephone, message);
  };

  // Ligne compacte utilisée dans Archivées/Non réclamé à la place de la
  // carte complète — juste de quoi identifier et rouvrir la fiche.
  const renderCompactRow = (t) => (
    <div key={t.id} className="sav-compact-row" onClick={() => openEdit(t)}>
      <div className="sav-compact-top">
        <span className="sav-compact-num sav-mono">{t.numero}</span>
        <span className="sav-compact-date">{formatDate(t.createdAt)}</span>
      </div>
      <div className="sav-compact-nom">{t.nom || "Sans nom"}</div>
      <div className="sav-compact-tel sav-mono">{t.telephone || "—"}</div>
    </div>
  );

  const renderCard = (t) => (
    <div key={t.id} className="sav-card" onClick={() => openEdit(t)}>
      <div className="notch" />
      <div className="stripe" style={{ background: STATUT_COLOR[t.statut] || "var(--line)" }} />
      <button
        className="sav-card-tag-btn"
        title="Imprimer l'étiquette"
        onClick={(e) => {
          e.stopPropagation();
          doPrintLabel(t);
        }}
      >
        <Tag size={13} />
      </button>
      <button
        className="sav-card-tag-btn sav-card-del-btn"
        title="Supprimer la fiche"
        onClick={(e) => {
          e.stopPropagation();
          setConfirmDelete(t.id);
        }}
      >
        <Trash2 size={13} />
      </button>
      {t.archived ? (
        <button
          className="sav-card-tag-btn sav-card-unarchive-btn"
          title="Désarchiver la fiche"
          onClick={(e) => {
            e.stopPropagation();
            unarchiveTicket(t);
          }}
        >
          <ArchiveRestore size={13} />
        </button>
      ) : (
        <button
          className="sav-card-tag-btn sav-card-unarchive-btn"
          title="Archiver la fiche"
          onClick={(e) => {
            e.stopPropagation();
            archiveTicket(t);
          }}
        >
          <Archive size={13} />
        </button>
      )}
      <div className="num sav-mono">{t.numero}</div>
      {t.service === "Appeler le client" ? (
        <div className="service">
          {t.appelDepartement && (
            <span style={{ color: SERVICE_COLOR[t.appelDepartement] || "var(--text-muted)" }}>{t.appelDepartement} </span>
          )}
          <span style={{ color: SERVICE_COLOR["Appeler le client"] }}>Appeler le client</span>
          {(t.appelDate || t.appelHeure) && (
            <span style={{ color: isAppelOverdue(t.appelDate, t.appelHeure) ? "var(--red)" : "var(--text-muted)" }}>
              {" "}
              {formatAppelDateHeure(t.appelDate, t.appelHeure)}
            </span>
          )}
        </div>
      ) : t.service === "Sur site" ? (
        <div className="service">
          {t.surSiteType && (
            <span style={{ color: SERVICE_COLOR[t.surSiteType] || "var(--text-muted)" }}>{t.surSiteType} </span>
          )}
          <span style={{ color: SERVICE_COLOR["Sur site"] }}>Sur site</span>
          {(t.appelDate || t.appelHeure) && (
            <span style={{ color: isAppelOverdue(t.appelDate, t.appelHeure) ? "var(--red)" : "var(--text-muted)" }}>
              {" "}
              {formatAppelDateHeure(t.appelDate, t.appelHeure)}
            </span>
          )}
        </div>
      ) : (
        t.service && (
          <div className="service" style={{ color: SERVICE_COLOR[t.service] || "var(--text-muted)" }}>{t.service}</div>
        )
      )}
      <div className="nom">{t.nom || "Sans nom"}</div>
      <div className="modele"><Smartphone size={13} /> {t.marqueModele || "Modèle non précisé"}</div>
      <div className="foot">
        <span
          className="sav-badge"
          style={{
            background: "var(--graphite-800)",
            color: STATUT_COLOR[t.statut] || "var(--text-muted)",
          }}
        >
          {statutLabel(t.statut, t.service)}
        </span>
        <span className="date">{formatDate(t.createdAt)}</span>
      </div>
    </div>
  );

  return (
    <div className="sav-root">
      <style>{`
        .sav-root { --graphite-950:#14171B; --graphite-900:#1D2126; --graphite-800:#262B32; --graphite-700:#2F353D; --line:#383F48; --amber:#E8A33D; --amber-dim:#C98A2E; --teal:#4FB08A; --red:#E2604F; --text:#EDEFF2; --text-muted:#8B93A1; font-family:'IBM Plex Sans',-apple-system,sans-serif; background:var(--graphite-950); color:var(--text); min-height:100vh; max-width:980px; margin:0 auto; }
        .sav-root * { box-sizing:border-box; }
        @import url('https://fonts.googleapis.com/css2?family=Oswald:wght@500;600&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap');
        .sav-mono { font-family:'IBM Plex Mono',monospace; }
        .sav-display { font-family:'Oswald',sans-serif; text-transform:uppercase; letter-spacing:0.03em; }
        .sav-header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:20px 24px; border-bottom:1px solid var(--line); flex-wrap:wrap; }
        .sav-brand { display:flex; align-items:center; gap:10px; }
        .sav-brand .dot { width:10px; height:10px; border-radius:50%; background:var(--amber); }
        .sav-brand h1 { font-size:19px; font-weight:600; margin:0; }
        .sav-brand p { font-size:12px; color:var(--text-muted); margin:2px 0 0; }
        .sav-btn { display:inline-flex; align-items:center; gap:6px; padding:9px 16px; border-radius:8px; border:1px solid var(--line); background:var(--graphite-800); color:var(--text); font-size:13px; font-weight:500; cursor:pointer; transition:background 0.15s, border-color 0.15s; }
        .sav-btn:hover { background:var(--graphite-700); border-color:#4A525C; }
        .sav-btn.primary { background:var(--amber); border-color:var(--amber); color:#2A1B04; }
        .sav-btn.primary:hover { background:#F0AF4E; }
        .sav-btn.danger { background:transparent; border-color:var(--red); color:var(--red); }
        .sav-btn.danger:hover { background:rgba(226,96,79,0.12); }
        .sav-btn:disabled { opacity:0.5; cursor:not-allowed; }
        .sav-header-right { display:flex; align-items:center; gap:14px; }
        .sav-header-save-btn { width:38px; height:38px; padding:0; display:flex; align-items:center; justify-content:center; flex-shrink:0; }
        .sav-header-barcode { display:flex; flex-direction:column; align-items:center; gap:3px; background:#fff; padding:6px 10px; border-radius:6px; }
        .sav-header-barcode span { font-size:9px; color:#000; letter-spacing:0.06em; }
        .sav-sync { display:flex; align-items:center; gap:7px; font-size:12px; color:var(--text-muted); white-space:nowrap; }
        .sav-sync-dot { width:7px; height:7px; border-radius:50%; background:var(--teal); flex-shrink:0; }
        .sav-sync-dot.spinning { background:var(--amber); animation:sav-pulse 0.9s ease-in-out infinite; }
        @keyframes sav-pulse { 0%,100% { opacity:1; transform:scale(1); } 50% { opacity:0.4; transform:scale(0.7); } }
        .sav-toolbar { display:flex; align-items:center; gap:10px; padding:16px 24px; flex-wrap:wrap; border-bottom:1px solid var(--line); }
        .sav-search { flex:1; min-width:180px; display:flex; align-items:center; gap:8px; background:var(--graphite-900); border:1px solid var(--line); border-radius:8px; padding:8px 12px; }
        .sav-search input { flex:1; background:transparent; border:none; outline:none; color:var(--text); font-size:13px; }
        .sav-search input::placeholder { color:var(--text-muted); }
        .sav-tabs { display:flex; gap:6px; flex-wrap:wrap; }
        .sav-archive-hint { padding:8px 24px; font-size:11.5px; color:var(--text-muted); background:var(--graphite-900); border-bottom:1px solid var(--line); }
        .sav-archive-month { margin-bottom:22px; }
        .sav-archive-month-title { font-family:'Oswald',sans-serif; text-transform:uppercase; letter-spacing:0.04em; font-size:14px; color:var(--amber); margin:0 0 10px; padding-bottom:6px; border-bottom:1px solid var(--line); }
        .sav-archive-month-toggle { display:flex; align-items:center; gap:8px; width:100%; background:none; border:none; border-bottom:1px solid var(--line); cursor:pointer; padding:0 0 10px; text-align:left; }
        .sav-archive-chevron { transition:transform 0.15s ease; flex-shrink:0; }
        .sav-archive-chevron.collapsed { transform:rotate(-90deg); }
        .sav-archive-month-count { margin-left:auto; color:var(--text-muted); font-family:'IBM Plex Sans',sans-serif; text-transform:none; letter-spacing:0; font-size:12px; font-weight:400; }
        .sav-archive-day { margin-bottom:16px; }
        .sav-archive-day-title { font-size:12px; color:var(--text-muted); margin-bottom:8px; font-weight:500; }
        .sav-archive-day-toggle { display:flex; align-items:center; gap:7px; width:100%; background:none; border:none; cursor:pointer; padding:0; text-align:left; }
        .sav-compact-list { display:grid; grid-template-columns:repeat(auto-fill,minmax(200px,1fr)); gap:8px; }
        .sav-compact-row { display:flex; flex-direction:column; gap:3px; padding:9px 11px; background:var(--graphite-900); border:1px solid var(--line); border-radius:7px; cursor:pointer; font-size:12.5px; }
        .sav-compact-row:hover { background:var(--graphite-800); border-color:var(--amber); }
        .sav-compact-top { display:flex; align-items:center; justify-content:space-between; gap:8px; }
        .sav-compact-num { color:var(--text-muted); font-size:11px; }
        .sav-compact-date { color:var(--text-muted); font-size:11px; }
        .sav-compact-nom { font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .sav-compact-tel { color:var(--text-muted); font-size:11.5px; }
        .sav-tab { padding:7px 12px; border-radius:6px; font-size:12px; font-weight:500; cursor:pointer; border:1px solid transparent; color:var(--text-muted); white-space:nowrap; }
        .sav-tab.active { background:var(--graphite-800); border-color:var(--line); color:var(--text); }
        .sav-tab .n { opacity:0.6; margin-left:4px; }
        .sav-body { padding:20px 24px; min-height:200px; }
        .sav-empty { text-align:center; padding:60px 20px; color:var(--text-muted); }
        .sav-empty .ic { font-size:32px; margin-bottom:10px; opacity:0.5; }
        .sav-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(230px,1fr)); gap:14px; }
        .sav-card { position:relative; background:var(--graphite-900); border:1px solid var(--line); border-radius:10px; padding:16px 16px 14px; cursor:pointer; transition:border-color 0.15s, transform 0.1s; overflow:hidden; }
        .sav-card:hover { border-color:#4A525C; transform:translateY(-1px); }
        .sav-card .notch { position:absolute; top:-8px; left:18px; width:16px; height:16px; border-radius:50%; background:var(--graphite-950); border:1px solid var(--line); }
        .sav-card-tag-btn { position:absolute; top:12px; right:12px; width:26px; height:26px; border-radius:6px; border:1px solid var(--line); background:var(--graphite-800); color:var(--text-muted); display:flex; align-items:center; justify-content:center; cursor:pointer; }
        .sav-card-tag-btn:hover { color:var(--amber); border-color:var(--amber); }
        .sav-card-del-btn { right:44px; }
        .sav-card-del-btn:hover { color:var(--red); border-color:var(--red); }
        .sav-card-unarchive-btn { right:76px; }
        .sav-card-unarchive-btn:hover { color:var(--teal); border-color:var(--teal); }
        .sav-card .stripe { position:absolute; top:0; right:0; bottom:0; width:5px; border-radius:0; }
        .sav-card .num { font-size:11px; color:var(--text-muted); margin:6px 92px 8px 0; }
        .sav-card .nom { font-size:15px; font-weight:600; margin:0 0 4px; }
        .sav-card .service { font-size:11px; font-weight:600; margin:0 0 6px; text-transform:uppercase; letter-spacing:0.03em; }
        .sav-card .modele { font-size:12.5px; color:var(--text-muted); display:flex; align-items:center; gap:5px; margin-bottom:10px; }
        .sav-card .foot { display:flex; align-items:center; justify-content:space-between; margin-top:10px; padding-top:10px; border-top:1px solid var(--line); }
        .sav-badge { font-size:10.5px; font-weight:600; padding:3px 8px; border-radius:5px; text-transform:uppercase; letter-spacing:0.02em; }
        .sav-card .date { font-size:11px; color:var(--text-muted); }
        .sav-form-section { background:var(--graphite-900); border:1px solid var(--line); border-radius:10px; padding:18px 20px; margin-bottom:14px; }
        .sav-form-section h3 { font-size:12px; text-transform:uppercase; letter-spacing:0.06em; color:var(--amber); margin:0 0 14px; font-weight:600; }
        .sav-field-row { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:12px; margin-bottom:12px; }
        .sav-pieces-add-btn { align-self:flex-end; width:38px; height:38px; border-radius:7px; border:1px solid var(--line); background:var(--graphite-800); color:var(--amber); display:flex; align-items:center; justify-content:center; cursor:pointer; flex-shrink:0; }
        .sav-pieces-add-btn:hover { border-color:var(--amber); }
        .sav-pieces-add-btn:disabled { opacity:0.4; cursor:not-allowed; }
        .sav-pieces-list { display:flex; flex-direction:column; gap:8px; margin-top:4px; }
        .sav-pieces-header { margin-bottom:-2px; }
        .sav-pieces-header label { display:block; font-size:11.5px; color:var(--text-muted); margin-bottom:0; }
        .sav-pieces-row { display:grid; grid-template-columns:1.3fr 1fr 1fr 1fr auto; gap:8px; align-items:center; }
        .sav-pieces-row input { background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:8px 10px; color:var(--text); font-size:12.5px; font-family:inherit; width:100%; }
        .sav-pieces-row input[readonly] { color:var(--amber); font-weight:600; cursor:default; }
        .sav-pieces-remove-btn { width:32px; height:32px; border-radius:7px; border:1px solid var(--line); background:var(--graphite-800); color:var(--red); display:flex; align-items:center; justify-content:center; cursor:pointer; flex-shrink:0; }
        .sav-pieces-remove-btn:hover { border-color:var(--red); }
        .sav-field-row:last-child { margin-bottom:0; }
        .sav-field label { display:block; font-size:11.5px; color:var(--text-muted); margin-bottom:5px; }
        .sav-field input, .sav-field select, .sav-field textarea { width:100%; background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:9px 10px; color:var(--text); font-size:13.5px; outline:none; font-family:inherit; }
        .sav-field input:focus, .sav-field select:focus, .sav-field textarea:focus { border-color:var(--amber); }
        .sav-field textarea { resize:vertical; min-height:60px; }
        .sav-checks { display:flex; flex-wrap:wrap; gap:14px; }
        .sav-check { display:flex; align-items:center; gap:6px; font-size:13px; cursor:pointer; color:var(--text); }
        .sav-check input { accent-color:var(--amber); width:15px; height:15px; }
        .sav-etats { display:flex; flex-wrap:wrap; gap:8px; }
        .sav-etat-pill { padding:7px 14px; border-radius:20px; font-size:12.5px; font-weight:500; cursor:pointer; border:1px solid var(--line); background:var(--graphite-800); color:var(--text-muted); }
        .sav-etat-pill.sel { color:#14171B; border-color:transparent; }
        .sav-ck-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(140px,1fr)); gap:8px; }
        .sav-schema-tasks-row { display:flex; gap:28px; flex-wrap:wrap; align-items:flex-start; margin-top:6px; }
        .sav-schema-col { flex:0 0 auto; }
        .sav-tasks-col { flex:1 1 280px; min-width:240px; }
        .sav-switch-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(118px,1fr)); gap:6px; }
        .sav-switch-item { display:flex; align-items:center; justify-content:space-between; gap:6px; background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:6px 8px 6px 10px; cursor:pointer; user-select:none; }
        .sav-switch-item .lbl { font-size:11px; line-height:1.2; }
        .sav-switch-badge { font-size:9.5px; font-weight:700; padding:2px 6px; border-radius:5px; min-width:38px; text-align:center; white-space:nowrap; flex-shrink:0; }
        .sav-tasks-detail-input { margin-top:8px; width:100%; background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:8px 10px; color:var(--text); font-size:13px; font-family:inherit; }
        .sav-appel-datetime { margin-top:10px; }
        .sav-adresse-suggestions { position:absolute; z-index:5; top:100%; left:0; right:0; margin-top:2px; background:var(--graphite-900); border:1px solid var(--line); border-radius:7px; overflow:hidden; box-shadow:0 6px 16px rgba(0,0,0,0.35); }
        .sav-adresse-suggestion { display:block; width:100%; text-align:left; padding:8px 10px; background:none; border:none; color:var(--text); font-size:12.5px; cursor:pointer; }
        .sav-adresse-suggestion:hover { background:var(--graphite-800); color:var(--amber); }
        .sav-appel-datetime input[type=date], .sav-appel-datetime input[type=time] { background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:8px 10px; color:var(--text); font-size:13px; font-family:inherit; color-scheme:dark; }
        .sav-tasks-columns-wrap { display:flex; gap:10px; align-items:flex-start; }
        .sav-tasks-columns-wrap .sav-switch-grid { flex:1; }
        .sav-switch-column { display:flex; flex-direction:column; gap:6px; flex:0 0 150px; }
        .sav-ck-item { display:flex; align-items:center; justify-content:space-between; background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:8px 10px 8px 12px; cursor:pointer; user-select:none; }
        .sav-ck-item span.lbl { font-size:12.5px; }
        .sav-ck-status { font-size:10.5px; font-weight:700; padding:3px 8px; border-radius:5px; min-width:34px; text-align:center; }
        .sav-actions-bar { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:16px 24px; border-top:1px solid var(--line); flex-wrap:wrap; }
        .sav-actions-left, .sav-actions-right { display:flex; gap:8px; flex-wrap:wrap; }
        /* Messages affichés au milieu de l'écran (visibles quelle que soit la
           position de défilement) ; un clic dessus les ferme. */
        .sav-notice, .sav-error { position:fixed; top:50%; left:50%; transform:translate(-50%,-50%); z-index:3000; display:flex; align-items:center; gap:10px; width:max-content; max-width:min(520px, calc(100vw - 32px)); padding:16px 20px; border-radius:12px; font-size:14.5px; line-height:1.4; cursor:pointer; box-shadow:0 12px 40px rgba(0,0,0,0.55); animation:savToastIn .18s ease-out; }
        .sav-notice { background:#12261E; border:1px solid #4FB08A; color:#B8EAD2; }
        .sav-error { background:#2B1613; border:1px solid var(--red); color:#F8C4BD; }
        .sav-toast-hint { display:block; font-size:11px; opacity:.65; margin-top:4px; }
        @keyframes savToastIn { from { opacity:0; transform:translate(-50%,-46%); } to { opacity:1; transform:translate(-50%,-50%); } }
        @media print { .sav-notice, .sav-error { display:none !important; } }
        .sav-confirm { position:fixed; inset:0; background:rgba(0,0,0,0.6); display:flex; align-items:center; justify-content:center; z-index:50; border-radius:14px; }
        .sav-confirm-box { background:var(--graphite-900); border:1px solid var(--line); border-radius:12px; padding:20px 22px; max-width:320px; }
        .sav-sms-box { width:320px; max-width:90vw; text-align:left; }
        .sav-sms-title { font-family:'Oswald',sans-serif; text-transform:uppercase; letter-spacing:0.03em; font-size:14px; margin:0 0 14px; color:var(--text); }
        .sav-sms-list { display:flex; flex-direction:column; gap:8px; margin-bottom:4px; }
        .sav-sms-item { text-align:left; padding:10px 12px; border-radius:7px; border:1px solid var(--line); background:var(--graphite-800); color:var(--text); font-size:13px; cursor:pointer; }
        .sav-sms-item:hover { border-color:var(--amber); color:var(--amber); }
        .sav-sms-call-item { width:100%; margin-bottom:10px; border-color:var(--teal); color:var(--teal); font-weight:600; }
        .sav-sms-call-item:hover { background:rgba(79,176,138,0.12); border-color:var(--teal); color:var(--teal); }
        .sav-sms-edit-company { background:none; border:none; color:var(--text-muted); font-size:11px; text-decoration:underline; cursor:pointer; padding:6px 0 0; }
        .sav-sms-textarea { width:100%; min-height:100px; background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:8px 10px; color:var(--text); font-size:13px; font-family:inherit; resize:vertical; margin-top:4px; }
        .sav-sms-hint { font-size:11px; color:var(--text-muted); margin:6px 0 14px; }
        .sav-confirm-box p { font-size:14px; margin:0 0 16px; }
        .sav-confirm-box .row { display:flex; gap:8px; justify-content:flex-end; }
        .sav-loading { display:flex; align-items:center; justify-content:center; gap:8px; padding:60px; color:var(--text-muted); }
        .sav-spin { animation:sav-spin 0.8s linear infinite; }
        @keyframes sav-spin { to { transform:rotate(360deg); } }
        .sav-footnote { padding:12px 24px; font-size:11px; color:var(--text-muted); border-top:1px solid var(--line); }
        .sav-legal-footer p { margin:0 0 4px; font-size:10.5px; font-style:italic; line-height:1.4; }
        .sav-credit { margin:8px 0 0; padding-top:8px; border-top:1px solid var(--line); font-size:10px; color:var(--text-muted); }
        .sav-print-only { display:none; }
        .sav-label-controls { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
        .sav-label-controls select { background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:8px 10px; color:var(--text); font-size:12.5px; }
        .sav-label-controls input[type=number] { width:64px; background:var(--graphite-800); border:1px solid var(--line); border-radius:7px; padding:8px 8px; color:var(--text); font-size:12.5px; }
        @media print {
          .sav-root > *:not(.sav-print-sheet):not(.sav-print-label) { display:none !important; }
          .sav-print-sheet { display:block !important; background:transparent; color:#000; padding:14mm; page:ticket; }
          .sav-print-sheet h2 { font-size:18px; margin:0 0 4px; }
          .sav-print-sheet .psheet-barcode { display:flex; flex-direction:column; align-items:center; margin-bottom:10px; }
          .sav-print-sheet .psheet-ean-digits { font-family:'IBM Plex Mono',monospace; font-size:9px; letter-spacing:0.08em; margin-top:2px; color:#000; }
          .sav-print-sheet .pgrid { display:grid; grid-template-columns:1fr 1fr; gap:6px 24px; font-size:13px; margin:14px 0; }
          .sav-print-sheet .pgrid div span.k { color:#000; font-weight:600; display:inline-block; min-width:140px; }
          .sav-print-sheet .pck { display:grid; grid-template-columns:repeat(3,1fr); gap:4px; font-size:12px; margin-top:10px; }
          .sav-print-sheet .pfooter { margin-top:14px; padding-top:8px; border-top:1px solid #000; }
          .sav-print-sheet .pfooter p { font-size:8.5px; font-style:italic; color:#000; margin:0 0 3px; line-height:1.3; }
          .sav-print-label { display:flex !important; page:label; width:100%; height:100%; background:#fff; color:#111; box-sizing:border-box; flex-direction:column; align-items:center; justify-content:center; text-align:center; padding:1.2mm; overflow:hidden; }
          .sav-print-label .lbl-num { font-family:'IBM Plex Mono',monospace; font-weight:600; font-size:12pt; letter-spacing:0.02em; line-height:1.1; max-width:100%; white-space:nowrap; }
          .sav-print-label .lbl-date { font-family:'IBM Plex Mono',monospace; font-size:6.5pt; color:#333; margin-top:0.4mm; line-height:1; }
          .sav-print-label .lbl-nom { font-size:8pt; margin-top:0.8mm; font-weight:600; line-height:1.1; max-width:100%; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
          .sav-print-label .lbl-modele { font-size:7pt; color:#333; margin-top:0.3mm; line-height:1.1; max-width:100%; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
          .sav-print-label .lbl-barcode { margin-top:1mm; display:flex; flex-direction:column; align-items:center; }
          .sav-print-label .lbl-ean-digits { font-family:'IBM Plex Mono',monospace; font-size:5.5pt; letter-spacing:0.05em; margin-top:0.4mm; line-height:1; }
        }
        @page ticket { size:176mm 250mm; margin:0; }
        @page label { size:${labelPreset === "pos80" ? labelSize.h : labelSize.w}mm ${labelPreset === "pos80" ? labelSize.w : labelSize.h}mm; margin:2mm; }
      `}</style>

      {error && (
        <div className="sav-error" role="alert" onClick={() => setError("")} title="Cliquer pour fermer">
          <AlertCircle size={20} style={{ flexShrink: 0 }} />
          <div>
            {error}
            <span className="sav-toast-hint">Cliquer pour fermer</span>
          </div>
        </div>
      )}
      {notice && !error && (
        <div className="sav-notice" role="status" onClick={() => setNotice("")} title="Cliquer pour fermer">
          {notice}
        </div>
      )}

      {view === "list" && (
        <>
          <div className="sav-header">
            <div className="sav-brand">
              <span className="dot" />
              <div>
                <h1 className="sav-display">Atelier — Prise en charge</h1>
                <p>{tickets.length} fiche{tickets.length !== 1 ? "s" : ""} enregistrée{tickets.length !== 1 ? "s" : ""}</p>
              </div>
            </div>
            <div className="sav-header-right">
              <div className="sav-sync" title="Les fiches se resynchronisent automatiquement toutes les 8 secondes">
                <span className={`sav-sync-dot ${syncing ? "spinning" : ""}`} />
                {syncing ? "Synchronisation..." : `Synchronisé ${formatAgo(lastSync)}`}
              </div>
              <button className="sav-btn primary" onClick={openNew}>
                <Plus size={16} /> Nouvelle fiche
              </button>
            </div>
          </div>

          <div className="sav-toolbar">
            <div className="sav-search">
              <Search size={15} color="var(--text-muted)" />
              <input placeholder="Rechercher un nom, un modèle, un IMEI..." value={search} onChange={(e) => setSearch(e.target.value)} />
              {search && (
                <X size={14} style={{ cursor: "pointer", color: "var(--text-muted)" }} onClick={() => setSearch("")} />
              )}
            </div>
            <div className="sav-tabs">
              {["Toutes", "Reçu", ...SERVICES, ...STATUTS.filter((s) => s !== "Reçu"), "Archivées", "Non réclamé"].map((s) => {
                const color = tabColor(s);
                const isActive = statutFilter === s;
                return (
                  <div
                    key={s}
                    className={`sav-tab ${isActive ? "active" : ""}`}
                    onClick={() => setStatutFilter(s)}
                    style={isActive ? { borderColor: color, boxShadow: `0 0 0 1px ${color}, 0 3px 10px -2px ${color}` } : undefined}
                  >
                    {s} <span className="n">{counts[s] || 0}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {statutFilter === "Archivées" && (
            <div className="sav-archive-hint">
              Fiches restituées, archivées automatiquement 24h après restitution — classées par mois puis par jour, et supprimées définitivement après 367 jours d'archivage.
            </div>
          )}
          {statutFilter === "Non réclamé" && (
            <div className="sav-archive-hint">
              Fiches au statut Appel/SMS ou Attente retour client depuis plus de 15 jours, passées automatiquement en Non réclamé (ou manuellement avec Alt+M puis N dans une fiche) — classées par mois puis par jour, et supprimées définitivement après 367 jours dans cet état.
            </div>
          )}

          <div className="sav-body">
            {loading ? (
              <div className="sav-loading">
                <Loader2 size={18} className="sav-spin" /> Chargement des fiches...
              </div>
            ) : filtered.length === 0 ? (
              <div className="sav-empty">
                <div className="ic"><Smartphone size={32} /></div>
                {tickets.length === 0 ? (
                  <>
                    <p style={{ marginBottom: 6 }}>Aucune fiche pour l'instant.</p>
                    <p style={{ fontSize: 12.5 }}>Créez la première prise en charge avec le bouton ci-dessus.</p>
                  </>
                ) : (
                  <p>Aucune fiche ne correspond à cette recherche.</p>
                )}
              </div>
            ) : (
              <div className="sav-archive-groups">
                {dateGroups.map((month, idx) => {
                  const isCompact = statutFilter === "Archivées" || statutFilter === "Non réclamé";
                  const count = month.days.reduce((acc, d) => acc + d.tickets.length, 0);
                  // Les clés d'état incluent l'onglet (statutFilter) pour que
                  // replier/déplier un mois dans "Archivées" n'affecte pas
                  // "Non réclamé", même si le même mois existe dans les deux.
                  const monthStateKey = `${statutFilter}:${month.key}`;
                  const isCollapsed = isCompact && (collapsedMonths[monthStateKey] !== undefined ? collapsedMonths[monthStateKey] : true);
                  return (
                    <div key={month.key} className="sav-archive-month">
                      {isCompact ? (
                        <button
                          type="button"
                          className="sav-archive-month-title sav-archive-month-toggle"
                          onClick={() => setCollapsedMonths((prev) => ({ ...prev, [monthStateKey]: !isCollapsed }))}
                        >
                          <ChevronDown size={14} className={`sav-archive-chevron ${isCollapsed ? "collapsed" : ""}`} />
                          {month.label}
                          <span className="sav-archive-month-count">({count} fiche{count > 1 ? "s" : ""})</span>
                        </button>
                      ) : (
                        <h4 className="sav-archive-month-title">{month.label}</h4>
                      )}
                      {!isCollapsed &&
                        month.days.map((day, dayIdx) => {
                          const dayStateKey = `${statutFilter}:${day.key}`;
                          const dayCollapsed =
                            isCompact && (collapsedDays[dayStateKey] !== undefined ? collapsedDays[dayStateKey] : true);
                          return (
                            <div key={day.key} className="sav-archive-day">
                              {isCompact ? (
                                <button
                                  type="button"
                                  className="sav-archive-day-title sav-archive-day-toggle"
                                  onClick={() => setCollapsedDays((prev) => ({ ...prev, [dayStateKey]: !dayCollapsed }))}
                                >
                                  <ChevronDown size={12} className={`sav-archive-chevron ${dayCollapsed ? "collapsed" : ""}`} />
                                  {day.label}
                                  <span className="sav-archive-month-count">({day.tickets.length} fiche{day.tickets.length > 1 ? "s" : ""})</span>
                                </button>
                              ) : (
                                <div className="sav-archive-day-title">{day.label}</div>
                              )}
                              {!dayCollapsed && (
                                isCompact ? (
                                  <div className="sav-compact-list">
                                    {day.tickets.map((t) => renderCompactRow(t))}
                                  </div>
                                ) : (
                                  <div className="sav-grid">
                                    {day.tickets.map((t) => renderCard(t))}
                                  </div>
                                )
                              )}
                            </div>
                          );
                        })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="sav-footnote">
            <p style={{ margin: "0 0 8px" }}>Les fiches sont enregistrées dans votre compte et visibles uniquement par vous.</p>
            <div className="sav-legal-footer">
              <p><strong>Devis et prise en charge :</strong> le montant du devis ou des frais de prise en charge sera déduit du montant total de la réparation si celle-ci est effectuée par nos soins.</p>
              <p><strong>Données personnelles :</strong> nous déclinons toute responsabilité en cas de perte, d'altération ou d'inaccessibilité des données présentes sur l'appareil. Le client est invité à effectuer, dans la mesure du possible, une sauvegarde complète de ses données sur un support externe avant tout dépôt ou envoi de matériel.</p>
              <p><strong>Éléments endommagés :</strong> lors du démontage, des éléments préalablement fragilisés, usés ou endommagés peuvent être découverts. Nous ne saurions être tenus responsables des dommages ou dysfonctionnements résultant de cet état préexistant. Toute réparation supplémentaire rendue nécessaire fera l'objet d'un devis complémentaire avant intervention.</p>
              <p><strong>Imprimantes et consommables compatibles :</strong> en cas d'utilisation de consommables compatibles, un jeu de consommables d'origine pourra être installé afin d'effectuer les tests et/ou le diagnostic de l'imprimante. Le coût de ces consommables reste entièrement à la charge du client, quel que soit le résultat des tests ou de la réparation.</p>
            </div>
            <p className="sav-credit">Créé par Serge Mata avec Claude AI — V: {getBuildVersion()}</p>
          </div>
        </>
      )}

      {view === "edit" && current && (
        <>
          <div className="sav-header">
            <div className="sav-brand">
              <button className="sav-btn" onClick={backToList} style={{ padding: "8px 10px" }}>
                <ArrowLeft size={16} />
              </button>
              <div>
                <h1 className="sav-display" style={{ fontSize: 16 }}>{current.id ? "Modifier la fiche" : "Nouvelle fiche"}</h1>
                <p className="sav-mono">{current.numero}</p>
              </div>
            </div>
            <div className="sav-header-right">
              <div className="sav-sync" title="La fiche s'enregistre automatiquement toutes les 20 secondes si le nom et le téléphone sont remplis">
                <span className={`sav-sync-dot ${autoSaving ? "spinning" : ""}`} />
                {autoSaving
                  ? "Sauvegarde..."
                  : lastAutoSave
                  ? `Sauvegardé ${formatAgo(lastAutoSave)}`
                  : "Sauvegarde auto"}
              </div>
              {current.ean14 && (
                <div className="sav-header-barcode" title={`Code EAN-14 : ${current.ean14}`}>
                  <Barcode digits={current.ean14} widthMm={34} heightMm={8} />
                  <span className="sav-mono">{current.ean14}</span>
                </div>
              )}
              {companyConfig.posIp && (
                <button
                  className="sav-btn sav-header-save-btn"
                  onClick={printPos80}
                  disabled={posPrinting || saving || !current.nom.trim() || !current.telephone.trim() || !current.service}
                  title="Enregistrer puis imprimer l'étiquette POS80"
                >
                  {posPrinting ? <Loader2 size={16} /> : <Printer size={16} />}
                </button>
              )}
              <button
                className="sav-btn primary sav-header-save-btn"
                onClick={saveTicket}
                disabled={saving || !current.nom.trim() || !current.telephone.trim() || !current.service}
                title="Enregistrer"
              >
                <Save size={16} />
              </button>
            </div>
          </div>

          <div className="sav-body">
            <div className="sav-form-section">
              <h3>Informations client</h3>
              <div className="sav-field-row">
                <div className="sav-field">
                  <label>Nom <span style={{ color: "var(--red)" }}>*</span></label>
                  <input
                    value={current.nom}
                    onChange={(e) => update({ nom: e.target.value })}
                    onBlur={() => setNomTouched(true)}
                    placeholder="Nom du client"
                    required
                    style={nomInvalid ? { borderColor: "var(--red)" } : undefined}
                  />
                  {nomInvalid && (
                    <span style={{ display: "block", marginTop: 4, fontSize: 11, color: "var(--red)" }}>
                      Le nom est obligatoire.
                    </span>
                  )}
                </div>
                <div className="sav-field">
                  <label>Téléphone <span style={{ color: "var(--red)" }}>*</span></label>
                  <input
                    value={current.telephone}
                    onChange={(e) => update({ telephone: e.target.value })}
                    onBlur={() => setTelephoneTouched(true)}
                    placeholder="06 12 34 56 78"
                    required
                    style={telephoneInvalid ? { borderColor: "var(--red)" } : undefined}
                  />
                  {telephoneInvalid && (
                    <span style={{ display: "block", marginTop: 4, fontSize: 11, color: "var(--red)" }}>
                      Le téléphone est obligatoire.
                    </span>
                  )}
                </div>
                <div className="sav-field">
                  <label>Service <span style={{ color: "var(--red)" }}>*</span></label>
                  <select
                    value={current.service}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "Sur site" && !SUR_SITE_STATUTS.includes(current.statut)) {
                        // Une fiche "Sur site" n'accepte que Reçu / En cours /
                        // Prêt : si le statut actuel n'en fait pas partie, on
                        // le ramène à "Reçu" pour rester cohérent.
                        update({ service: val, statut: "Reçu" });
                      } else {
                        update({ service: val });
                      }
                    }}
                    onBlur={() => setServiceTouched(true)}
                    style={{
                      color: SERVICE_COLOR[current.service] || undefined,
                      fontWeight: current.service ? 600 : 400,
                      ...(serviceInvalid ? { borderColor: "var(--red)" } : {}),
                    }}
                  >
                    <option value="">-</option>
                    <option value="Informatique" style={{ color: SERVICE_COLOR["Informatique"] }}>Informatique</option>
                    <option value="Téléphonie" style={{ color: SERVICE_COLOR["Téléphonie"] }}>Téléphonie</option>
                    <option value="Imprimante" style={{ color: SERVICE_COLOR["Imprimante"] }}>Imprimante</option>
                    <option value="Tablette" style={{ color: SERVICE_COLOR["Tablette"] }}>Tablette</option>
                    <option value="Appeler le client" style={{ color: SERVICE_COLOR["Appeler le client"] }}>Appeler le client</option>
                    <option value="Sur site" style={{ color: SERVICE_COLOR["Sur site"] }}>Sur site</option>
                  </select>
                  {serviceInvalid && (
                    <span style={{ display: "block", marginTop: 4, fontSize: 11, color: "var(--red)" }}>
                      Le service est obligatoire.
                    </span>
                  )}
                  {current.service === "Appeler le client" && (
                    <select
                      value={current.appelDepartement}
                      onChange={(e) => update({ appelDepartement: e.target.value })}
                      style={{
                        marginTop: 6,
                        color: SERVICE_COLOR[current.appelDepartement] || undefined,
                        fontWeight: current.appelDepartement ? 600 : 400,
                      }}
                    >
                      <option value="">Concerne : -</option>
                      <option value="Informatique" style={{ color: SERVICE_COLOR["Informatique"] }}>Informatique</option>
                      <option value="Téléphonie" style={{ color: SERVICE_COLOR["Téléphonie"] }}>Téléphonie</option>
                    </select>
                  )}
                  {current.service === "Sur site" && (
                    <select
                      value={current.surSiteType}
                      onChange={(e) => update({ surSiteType: e.target.value })}
                      style={{
                        marginTop: 6,
                        color: SERVICE_COLOR[current.surSiteType] || undefined,
                        fontWeight: current.surSiteType ? 600 : 400,
                      }}
                    >
                      <option value="">Concerne : -</option>
                      <option value="Informatique" style={{ color: SERVICE_COLOR["Informatique"] }}>Informatique</option>
                      <option value="Autre" style={{ color: SERVICE_COLOR["Autre"] }}>Autre</option>
                    </select>
                  )}
                </div>
                <div className="sav-field">
                  <label>Email</label>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input value={current.email} onChange={(e) => update({ email: e.target.value })} placeholder="client@email.com" />
                    {current.email && current.email.trim() && (
                      <button
                        type="button"
                        className="sav-btn primary sav-header-save-btn"
                        onClick={openMailModal}
                        title="Écrire au client (ouvre votre messagerie avec le message prérempli)"
                      >
                        <Mail size={16} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <div className="sav-field-row">
                <div className="sav-field">
                  <label><Lock size={11} style={{ verticalAlign: -1, marginRight: 4 }} />Mot de passe</label>
                  <input value={current.motDePasse} onChange={(e) => update({ motDePasse: e.target.value })} placeholder="Mot de passe appareil" />
                </div>
                <div className="sav-field">
                  <label><Lock size={11} style={{ verticalAlign: -1, marginRight: 4 }} />Code déverrouillage</label>
                  <input value={current.codeDeverrouillage} onChange={(e) => update({ codeDeverrouillage: e.target.value })} placeholder="Code PIN, si applicable" />
                </div>
                <div className="sav-field">
                  <label>Statut</label>
                  <select
                    value={current.statut}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "Réparation validée par le client") {
                        // Option spéciale : ne reste jamais sélectionnée telle
                        // quelle, elle remet immédiatement la fiche en "En
                        // cours" tout en gardant une trace visible (texte
                        // Lime affiché sous Panne constatée).
                        changeStatut({ statut: "En cours", reparationValideeParClient: true });
                      } else if (val === "Attente retour client") {
                        // Si la fiche repasse en Attente retour client, le
                        // marqueur "Réparation validée par le client" n'a
                        // plus lieu d'être : on l'efface.
                        changeStatut({ statut: val, reparationValideeParClient: false });
                      } else {
                        changeStatut({ statut: val });
                      }
                    }}
                  >
                    <option value="Reçu">Reçu</option>
                    {current.service === "Sur site" && <option value="Prévu">Prévu</option>}
                    <option value="En cours">En cours</option>
                    {current.service !== "Sur site" && (
                      <>
                        <option value="Attente retour client">Attente retour client</option>
                        <option value="Réparation validée par le client">Réparation validée par le client</option>
                        <option value="Attente pièces">Attente pièces</option>
                      </>
                    )}
                    <option value="Prêt">{current.service === "Sur site" ? "Effectué" : "Prêt"}</option>
                    {current.service !== "Sur site" && (
                      <>
                        <option value="Appel/SMS">Appel/SMS</option>
                        <option value="Restitué">Restitué</option>
                      </>
                    )}
                  </select>
                  {current.service === "Sur site" && (
                    <span style={{ display: "block", marginTop: 4, fontSize: 11, color: "var(--text-muted)" }}>
                      Une fiche "Sur site" n'a que les statuts Reçu, Prévu, En cours et Effectué — Effectué l'archive automatiquement.
                    </span>
                  )}
                </div>
              </div>
              <div className="sav-schema-tasks-row">
                <div className="sav-schema-col">
                  <label style={{ display: "block", fontSize: 11.5, color: "var(--text-muted)", marginBottom: 8 }}>
                    Schéma de déverrouillage (facultatif) — cliquez les points dans l'ordre
                  </label>
                  <PatternLock value={current.schema} onChange={(schema) => update({ schema })} />
                </div>
                <div className="sav-tasks-col">
                  <label style={{ display: "block", fontSize: 11.5, color: "var(--text-muted)", marginBottom: 8 }}>
                    Interventions à prévoir
                  </label>
                  <div className="sav-tasks-columns-wrap">
                    <div className="sav-switch-grid">
                      {MAIN_TASK_ITEMS.map((t) => {
                        const state = current.taches[t.key];
                        return (
                          <div key={t.key} className="sav-switch-item" onClick={() => cycleTache(t.key)}>
                            <span className="lbl">{t.label}</span>
                            <span
                              className="sav-switch-badge"
                              style={{
                                background: state === "OK" ? "rgba(79,176,138,0.18)" : state === "à faire" ? "rgba(232,163,61,0.18)" : "var(--graphite-700)",
                                color: state === "OK" ? "var(--teal)" : state === "à faire" ? "var(--amber)" : "var(--text-muted)",
                              }}
                            >
                              {state || "-"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    <div className="sav-switch-column">
                      {RIGHT_COL_TASK_ITEMS.map((t) => {
                        const state = current.taches[t.key];
                        return (
                          <div key={t.key} className="sav-switch-item" onClick={() => cycleTache(t.key)}>
                            <span className="lbl">{t.label}</span>
                            <span
                              className="sav-switch-badge"
                              style={{
                                background: state === "OK" ? "rgba(79,176,138,0.18)" : state === "à faire" ? "rgba(232,163,61,0.18)" : "var(--graphite-700)",
                                color: state === "OK" ? "var(--teal)" : state === "à faire" ? "var(--amber)" : "var(--text-muted)",
                              }}
                            >
                              {state || "-"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  {current.taches.installOs && (
                    <input
                      className="sav-tasks-detail-input"
                      value={current.installOsDetail}
                      onChange={(e) => update({ installOsDetail: e.target.value })}
                      placeholder={current.taches.installOs === "à faire" ? "Préciser l'intervention Install Os (obligatoire)" : "Préciser l'intervention Install Os"}
                      style={installOsInvalid ? { borderColor: "var(--red)" } : undefined}
                    />
                  )}
                  {current.taches.imprimante && (
                    <input
                      className="sav-tasks-detail-input"
                      value={current.imprimanteDetail}
                      onChange={(e) => update({ imprimanteDetail: e.target.value })}
                      placeholder={current.taches.imprimante === "à faire" ? "Préciser l'intervention imprimante (obligatoire)" : "Préciser l'intervention imprimante"}
                      style={imprimanteInvalid ? { borderColor: "var(--red)" } : undefined}
                    />
                  )}
                  {(current.service === "Appeler le client" || current.service === "Sur site") && (
                    <div className="sav-appel-datetime">
                      <label style={{ display: "block", fontSize: 11.5, color: "var(--text-muted)", marginBottom: 6 }}>
                        {current.service === "Sur site" ? "Sur site" : "Appeler le client"} — date et heure prévues
                      </label>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          type="date"
                          value={current.appelDate}
                          onChange={(e) => update({ appelDate: e.target.value })}
                          style={{ flex: 1 }}
                        />
                        <input
                          type="time"
                          value={current.appelHeure}
                          onChange={(e) => update({ appelHeure: e.target.value })}
                          style={{ flex: 1 }}
                        />
                      </div>
                      {current.service === "Sur site" && (
                        <div className="sav-field" style={{ marginTop: 10, position: "relative" }}>
                          <label style={{ display: "block", fontSize: 11.5, color: "var(--text-muted)", marginBottom: 6 }}>
                            Adresse <span style={{ color: "var(--red)" }}>*</span>
                          </label>
                          <input
                            value={current.adresse}
                            onChange={(e) => {
                              adresseEditedRef.current = true;
                              update({ adresse: e.target.value });
                            }}
                            onBlur={() => setTimeout(() => setAdresseTouched(true), 150)}
                            placeholder="Numéro, rue, ville..."
                            style={adresseInvalid ? { borderColor: "var(--red)" } : undefined}
                          />
                          {adresseInvalid && (
                            <span style={{ display: "block", marginTop: 4, fontSize: 11, color: "var(--red)" }}>
                              L'adresse est obligatoire.
                            </span>
                          )}
                          {adresseSuggestions.length > 0 && (
                            <div className="sav-adresse-suggestions">
                              {adresseSuggestions.map((f) => (
                                <button
                                  type="button"
                                  key={f.properties.id}
                                  className="sav-adresse-suggestion"
                                  onClick={() => {
                                    update({ adresse: f.properties.label });
                                    setAdresseSuggestions([]);
                                    adresseEditedRef.current = false;
                                  }}
                                >
                                  {f.properties.label}
                                </button>
                              ))}
                            </div>
                          )}
                          <span style={{ display: "block", marginTop: 4, fontSize: 10.5, color: "var(--text-muted)" }}>
                            Suggestions Base Adresse Nationale (IGN) — vous pouvez aussi continuer à taper librement.
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="sav-form-section">
              <h3>Appareil</h3>
              <div className="sav-field-row">
                <div className="sav-field">
                  <label>Marque / modèle</label>
                  <input value={current.marqueModele} onChange={(e) => update({ marqueModele: e.target.value })} placeholder="iPhone 13, Dell XPS..." />
                </div>
                <div className="sav-field">
                  <label>N° IMEI / Série</label>
                  <input className="sav-mono" value={current.imei} onChange={(e) => update({ imei: e.target.value })} placeholder="IMEI ou n° série" />
                </div>
              </div>
              <div className="sav-field">
                <label>Panne constatée</label>
                <textarea value={current.panne} onChange={(e) => update({ panne: e.target.value })} placeholder="Description de la panne" />
              </div>
              {current.reparationValideeParClient && (
                <div style={{ color: "lime", fontWeight: 600, fontSize: 13, margin: "0 0 12px" }}>
                  Réparation validée par le client
                </div>
              )}
              <div className="sav-field">
                <label>Diagnostic / Intervention</label>
                <textarea
                  value={current.diagnostic}
                  onChange={(e) => update({ diagnostic: e.target.value })}
                  placeholder="Diagnostic posé et intervention réalisée"
                  style={{ color: "#FF0000" }}
                />
              </div>
            </div>

            <div className="sav-form-section">
              <h3>Tarification</h3>
              <div className="sav-field-row">
                <div className="sav-field">
                  <label>Total (€)</label>
                  <input
                    value={current.total}
                    onChange={(e) => update({ total: e.target.value })}
                    placeholder="0.00"
                    style={koOkColor(current.total) ? { color: koOkColor(current.total) } : undefined}
                  />
                </div>
                <div className="sav-field">
                  <label>Prise en charge à déduire (€)</label>
                  <input
                    value={current.priseEnCharge}
                    onChange={(e) => update({ priseEnCharge: e.target.value })}
                    placeholder="0.00"
                    style={koOkColor(current.priseEnCharge) ? { color: koOkColor(current.priseEnCharge) } : undefined}
                  />
                </div>
                <button
                  type="button"
                  className="sav-pieces-add-btn"
                  onClick={addPieceRow}
                  disabled={(current.pieces || []).length >= 10}
                  title="Ajouter une ligne de pièce détachée"
                >
                  <Plus size={16} />
                </button>
              </div>
              {(current.pieces || []).length > 0 && (
                <div className="sav-pieces-list">
                  <div className="sav-pieces-row sav-pieces-header">
                    <label>Pièce</label>
                    <label>Tarif pièce € TTC</label>
                    <label>Main d'œuvre € TTC</label>
                    <label>Total € TTC</label>
                    <span />
                  </div>
                  {current.pieces.map((p, idx) =>
                    idx === 0 ? (
                      <div key={idx} className="sav-pieces-row">
                        <input
                          className="sav-pieces-piece"
                          value={p.piece}
                          onChange={(e) => updatePieceRow(idx, { piece: e.target.value })}
                          placeholder={`Pièce ${idx + 1}`}
                        />
                        <input
                          className="sav-pieces-num"
                          type="number"
                          step="0.01"
                          value={p.tarifPiece}
                          onChange={(e) => updatePieceRow(idx, { tarifPiece: e.target.value })}
                          placeholder="Tarif pièce € TTC"
                        />
                        <input
                          className="sav-pieces-num"
                          type="number"
                          step="0.01"
                          value={p.tarifMo}
                          onChange={(e) => updatePieceRow(idx, { tarifMo: e.target.value })}
                          placeholder="Main d'œuvre € TTC"
                        />
                        <input
                          className="sav-pieces-num"
                          type="number"
                          step="0.01"
                          value={p.total}
                          readOnly
                          title="Calculé automatiquement : somme des Tarif pièce (1 à 10) + Main d'œuvre"
                          placeholder="Total € TTC"
                        />
                        <button
                          type="button"
                          className="sav-pieces-remove-btn"
                          onClick={() => removePieceRow(idx)}
                          title="Supprimer cette ligne"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    ) : (
                      // Lignes 2 à 10 : uniquement Pièce et Tarif pièce,
                      // sur la même grille horizontale que la ligne 1
                      // (mêmes largeurs de colonnes), Main d'œuvre et
                      // Total laissées vides (réservées à des pièces
                      // annexes qui n'alimentent pas le SMS).
                      <div key={idx} className="sav-pieces-row">
                        <input
                          className="sav-pieces-piece"
                          value={p.piece}
                          onChange={(e) => updatePieceRow(idx, { piece: e.target.value })}
                          placeholder={`Pièce ${idx + 1}`}
                        />
                        <input
                          className="sav-pieces-num"
                          type="number"
                          step="0.01"
                          value={p.tarifPiece}
                          onChange={(e) => updatePieceRow(idx, { tarifPiece: e.target.value })}
                          placeholder="Tarif pièce € TTC"
                        />
                        <span />
                        <span />
                        <button
                          type="button"
                          className="sav-pieces-remove-btn"
                          onClick={() => removePieceRow(idx)}
                          title="Supprimer cette ligne"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>

            <div className="sav-form-section">
              <h3>Accessoires laissés</h3>
              <div className="sav-checks">
                {ACCESSOIRES.map((a) => (
                  <label key={a.key} className="sav-check">
                    <input type="checkbox" checked={!!current.accessoires[a.key]} onChange={(e) => updateAcc({ [a.key]: e.target.checked })} />
                    {a.label}
                  </label>
                ))}
                <label className="sav-check">
                  <input type="checkbox" checked={!!current.accessoires.autres} onChange={(e) => updateAcc({ autres: e.target.checked })} />
                  Autres
                </label>
                {current.accessoires.autres && (
                  <input
                    style={{ maxWidth: 200, background: "var(--graphite-800)", border: "1px solid var(--line)", borderRadius: 7, padding: "6px 10px", color: "var(--text)", fontSize: 13 }}
                    value={current.accessoires.autresTexte}
                    onChange={(e) => updateAcc({ autresTexte: e.target.value })}
                    placeholder="Préciser"
                  />
                )}
              </div>
            </div>

            <div className="sav-form-section">
              <h3>État du matériel</h3>
              <div className="sav-etats">
                {ETATS.map((e) => (
                  <div
                    key={e}
                    className={`sav-etat-pill ${current.etat === e ? "sel" : ""}`}
                    style={current.etat === e ? { background: ETAT_COLOR[e], borderColor: ETAT_COLOR[e] } : {}}
                    onClick={() => update({ etat: e })}
                  >
                    {e}
                  </div>
                ))}
              </div>
              {current.etat === "Autres" && (
                <input
                  style={{ marginTop: 10, maxWidth: 260, background: "var(--graphite-800)", border: "1px solid var(--line)", borderRadius: 7, padding: "8px 10px", color: "var(--text)", fontSize: 13 }}
                  value={current.etatAutresTexte}
                  onChange={(e) => update({ etatAutresTexte: e.target.value })}
                  placeholder="Préciser l'état"
                />
              )}
            </div>

            <div className="sav-form-section">
              <h3>Check-up SAV</h3>
              <div className="sav-ck-grid">
                {CHECKUP_ITEMS.map((c) => {
                  const st = current.checkup[c.key];
                  return (
                    <div key={c.key} className="sav-ck-item" onClick={() => cycleCheck(c.key)}>
                      <span className="lbl">{c.label}</span>
                      <span
                        className="sav-ck-status"
                        style={{
                          background: st === "OK" ? "rgba(79,176,138,0.18)" : st === "KO" ? "rgba(226,96,79,0.18)" : "var(--graphite-700)",
                          color: st === "OK" ? "var(--teal)" : st === "KO" ? "var(--red)" : "var(--text-muted)",
                        }}
                      >
                        {st || "—"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="sav-form-section">
              <h3>Remarque précision</h3>
              <div className="sav-field">
                <label>Remarque précision</label>
                <textarea value={current.remarque} onChange={(e) => update({ remarque: e.target.value })} placeholder="Remarque additionnelle" />
              </div>
            </div>
          </div>

          <div className="sav-actions-bar">
            <div className="sav-actions-left">
              {current.id && (
                <button className="sav-btn danger" onClick={() => setConfirmDelete(current.id)}>
                  <Trash2 size={15} /> Supprimer
                </button>
              )}
              <button className="sav-btn" onClick={() => doPrint(current)} title="Télécharge un fichier PDF de la fiche">
                <Printer size={15} /> Imprimer (PDF)
              </button>
              <button className="sav-btn" onClick={() => doPrintLabel(current)}>
                <Tag size={15} /> Étiquette
              </button>
              <div className="sav-label-controls">
                <select value={labelPreset} onChange={(e) => applyLabelPreset(e.target.value)}>
                  {LABEL_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
                {labelPreset === "custom" && (
                  <>
                    <input
                      type="number"
                      min="20"
                      max="150"
                      value={labelSize.w}
                      onChange={(e) => applyCustomLabelSize({ ...labelSize, w: parseInt(e.target.value, 10) || labelSize.w })}
                    />
                    <span style={{ color: "var(--text-muted)", fontSize: 12 }}>×</span>
                    <input
                      type="number"
                      min="15"
                      max="150"
                      value={labelSize.h}
                      onChange={(e) => applyCustomLabelSize({ ...labelSize, h: parseInt(e.target.value, 10) || labelSize.h })}
                    />
                    <span style={{ color: "var(--text-muted)", fontSize: 12 }}>mm</span>
                  </>
                )}
              </div>
              {companyConfig.posIp && (
                <button
                  className="sav-btn"
                  onClick={printPos80}
                  disabled={posPrinting || saving || !current.nom.trim() || !current.telephone.trim() || !current.service}
                  title="Enregistrer puis imprimer l'étiquette sur l'imprimante POS80"
                >
                  <Printer size={15} /> {posPrinting ? "Impression..." : "POS80"}
                </button>
              )}
              {(current.statut === "Attente pièces" || current.statut === "Attente retour client") && (() => {
                const ap = current.attentePieces || {};
                const filled = !!((Array.isArray(ap.lignes) ? ap.lignes.some((l) => l.trim()) : ap.piece) || ap.remarque);
                return (
                  <button className="sav-btn" onClick={() => setPiecesModalOpen(true)} title="Pièce commandée, prix, acompte, remarque">
                    <Package size={15} /> Pièces{filled ? " ●" : ""}
                  </button>
                );
              })()}
              {current.archived && (
                <button className="sav-btn" onClick={() => unarchiveTicket(current)} title="Retire la fiche des archives">
                  <ArchiveRestore size={15} /> Désarchiver
                </button>
              )}
              {current.id &&
                isAndroidDevice() &&
                SMS_TEMPLATE_KEYS_BY_STATUS[current.statut] &&
                ((current.telephone && current.telephone.trim()) ||
                  (current.service === "Sur site" && current.statut === "En cours")) && (
                  <button className="sav-btn" onClick={openSmsModal} title="Ouvre l'application SMS avec le message prérempli">
                    <MessageSquare size={15} /> SMS
                  </button>
                )}
            </div>
            <div className="sav-actions-right">
              <button className="sav-btn" onClick={backToList}>Annuler</button>
              <button className="sav-btn primary" onClick={saveTicket} disabled={saving || !current.nom.trim() || !current.telephone.trim() || !current.service}>
                <Save size={15} /> {saving ? "Enregistrement..." : "Enregistrer"}
              </button>
            </div>
          </div>
        </>
      )}

      {confirmDelete && (
        <div className="sav-confirm">
          <div className="sav-confirm-box">
            <p>Supprimer définitivement cette fiche ? Cette action est irréversible.</p>
            <div className="row">
              <button className="sav-btn" onClick={() => setConfirmDelete(null)}>Annuler</button>
              <button className="sav-btn danger" onClick={() => deleteTicket(confirmDelete)}>Supprimer</button>
            </div>
          </div>
        </div>
      )}

      {piecesModalOpen && current && (() => {
        const ap = current.attentePieces || {};
        // Anciennes fiches : une seule pièce saisie dans "piece".
        const lignes = Array.isArray(ap.lignes) ? ap.lignes : [ap.piece || ""];
        const setAp = (patch) => update({ attentePieces: { ...ap, lignes, ...patch } });
        const setLigne = (i, v) => setAp({ lignes: lignes.map((l, k) => (k === i ? v : l)) });
        const addLigne = () => { if (lignes.length < 10) setAp({ lignes: [...lignes, ""] }); };
        const delLigne = (i) => setAp({ lignes: lignes.length > 1 ? lignes.filter((_, k) => k !== i) : [""] });
        // La fenêtre s'adapte à la ligne la plus longue.
        const longest = Math.max(24, ...lignes.map((l) => l.length + 2));
        return (
          <div className="sav-confirm" onClick={() => setPiecesModalOpen(false)}>
            <div
              className="sav-confirm-box sav-sms-box"
              style={{ width: "fit-content", minWidth: 320, maxWidth: "92vw" }}
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="sav-sms-title">Attente pièces</h3>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <label style={{ fontSize: 11.5, color: "var(--text-muted)" }}>Pièces commandées</label>
                <button
                  type="button"
                  className="sav-pieces-add-btn"
                  style={{ width: 32, height: 32, alignSelf: "auto" }}
                  onClick={addLigne}
                  disabled={lignes.length >= 10}
                  title="Ajouter une pièce (10 maximum)"
                >
                  <Plus size={16} />
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {lignes.map((l, i) => (
                  <div key={i} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input
                      className="sav-tasks-detail-input"
                      style={{ marginTop: 0, width: `${longest}ch`, maxWidth: "100%" }}
                      value={l}
                      onChange={(e) => setLigne(i, e.target.value)}
                      placeholder="Pièce, référence, fournisseur…"
                      autoFocus={i === 0}
                    />
                    <button
                      type="button"
                      className="sav-pieces-remove-btn"
                      onClick={() => delLigne(i)}
                      title="Supprimer cette ligne"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="sav-field" style={{ marginTop: 12 }}>
                <label>Remarque</label>
                <textarea className="sav-sms-textarea" value={ap.remarque || ""} onChange={(e) => setAp({ remarque: e.target.value })} placeholder="Remarque libre" />
              </div>
              <p className="sav-sms-hint">Ces informations sont enregistrées avec la fiche (bouton Enregistrer).</p>
              <div className="row" style={{ justifyContent: "flex-end" }}>
                <button className="sav-btn primary" onClick={() => setPiecesModalOpen(false)}>OK</button>
              </div>
            </div>
          </div>
        );
      })()}

      {mailModalOpen && current && (
        <div className="sav-confirm" onClick={() => setMailModalOpen(false)}>
          <div className="sav-confirm-box sav-sms-box" onClick={(e) => e.stopPropagation()}>
            {mailStep === "templates" && (
              <>
                <h3 className="sav-sms-title">Choisir un message e-mail</h3>
                <div className="sav-sms-list">
                  {getEmailTemplatesForStatus(current.statut, current).map((t) => (
                    <button key={t.key} className="sav-sms-item" onClick={() => sendEmailTemplate(t.key)}>
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="row" style={{ justifyContent: "flex-end", marginTop: 4 }}>
                  <button className="sav-btn" onClick={() => setMailModalOpen(false)}>Fermer</button>
                </div>
              </>
            )}
            {mailStep === "custom" && (
              <>
                <h3 className="sav-sms-title">Message personnalisé</h3>
                <textarea
                  className="sav-sms-textarea"
                  value={mailCustomText}
                  onChange={(e) => setMailCustomText(e.target.value)}
                  placeholder="Rédigez votre message..."
                />
                <p className="sav-sms-hint">« Bonjour, » est ajouté au début, et la signature (nom et téléphone du magasin) à la fin.</p>
                <div className="row">
                  <button className="sav-btn" onClick={() => setMailStep("templates")}>Retour</button>
                  <button className="sav-btn primary" onClick={() => sendEmailTemplate("custom", mailCustomText.trim())} disabled={!mailCustomText.trim()}>
                    Ouvrir la messagerie
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {smsModalOpen && (
        <div className="sav-confirm" onClick={() => setSmsModalOpen(false)}>
          <div className="sav-confirm-box sav-sms-box" onClick={(e) => e.stopPropagation()}>
            {smsStep === "setup" && (
              <>
                <h3 className="sav-sms-title">Informations du magasin</h3>
                <div className="sav-field">
                  <label>Nom du magasin</label>
                  <input
                    value={companyFormDraft.companyName}
                    onChange={(e) => setCompanyFormDraft((d) => ({ ...d, companyName: e.target.value }))}
                    placeholder="Nom du magasin"
                  />
                </div>
                <div className="sav-field" style={{ marginTop: 10 }}>
                  <label>Téléphone du magasin</label>
                  <input
                    value={companyFormDraft.companyPhone}
                    onChange={(e) => setCompanyFormDraft((d) => ({ ...d, companyPhone: e.target.value }))}
                    placeholder="Téléphone du magasin"
                  />
                </div>
                <div className="sav-field" style={{ marginTop: 10 }}>
                  <label>Retour à l'accueil automatique</label>
                  <select
                    value={companyFormDraft.returnHomeSeconds ?? 0}
                    onChange={(e) => setCompanyFormDraft((d) => ({ ...d, returnHomeSeconds: Number(e.target.value) }))}
                  >
                    {RETURN_HOME_OPTIONS.map((s) => (
                      <option key={s} value={s}>{s === 0 ? "Désactivé" : `${s} secondes`}</option>
                    ))}
                  </select>
                  <span style={{ display: "block", marginTop: 4, fontSize: 11, color: "var(--text-muted)" }}>
                    Enregistre la fiche et revient à l'accueil si elle reste inactive ce délai.
                  </span>
                </div>
                <div className="sav-field" style={{ marginTop: 10 }}>
                  <label>POS80 :</label>
                  <input
                    value={companyFormDraft.posIp || ""}
                    onChange={(e) => setCompanyFormDraft((d) => ({ ...d, posIp: e.target.value }))}
                    placeholder="192.168.1.51"
                    inputMode="decimal"
                  />
                  <span style={{ display: "block", marginTop: 4, fontSize: 11, color: (companyFormDraft.posIp || "").trim() && !isValidPrinterIp(companyFormDraft.posIp) ? "var(--red)" : "var(--text-muted)" }}>
                    {(companyFormDraft.posIp || "").trim() && !isValidPrinterIp(companyFormDraft.posIp)
                      ? "Adresse IP invalide (réseau local uniquement : 192.168.x.x, 10.x.x.x ou 172.16 à 31.x.x)."
                      : "Adresse IP de l'imprimante thermique 80 mm (le port 9100 est renseigné automatiquement). Laisser vide pour masquer les boutons POS80."}
                  </span>
                </div>
                <div className="row" style={{ marginTop: 16 }}>
                  <button className="sav-btn" onClick={() => { setShopOnly(false); setSmsModalOpen(false); }}>Annuler</button>
                  <button
                    className="sav-btn primary"
                    onClick={saveCompanyConfig}
                    disabled={
                      !companyFormDraft.companyName.trim() ||
                      !companyFormDraft.companyPhone.trim() ||
                      ((companyFormDraft.posIp || "").trim() !== "" && !isValidPrinterIp(companyFormDraft.posIp))
                    }
                  >
                    Enregistrer
                  </button>
                </div>
              </>
            )}
            {smsStep === "templates" && (
              <>
                <h3 className="sav-sms-title">Choisir un message</h3>
                {(current.service === "Appeler le client" || current.statut === "En cours" || current.statut === "Prêt") && (
                  <button className="sav-sms-item sav-sms-call-item" onClick={callClientNow}>
                    📞 Appel Client
                  </button>
                )}
                <div className="sav-sms-list">
                  {getSmsTemplatesForStatus(current.statut, current.service, current).map((t) => (
                    <button key={t.key} className="sav-sms-item" onClick={() => sendSmsTemplate(t.key)}>
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="row" style={{ justifyContent: "space-between", marginTop: 4 }}>
                  <button
                    className="sav-sms-edit-company"
                    onClick={() => {
                      setCompanyFormDraft(companyConfig);
                      setSmsStep("setup");
                    }}
                  >
                    Modifier les informations du magasin
                  </button>
                  <button className="sav-btn" onClick={() => setSmsModalOpen(false)}>Fermer</button>
                </div>
              </>
            )}
            {smsStep === "custom" && (
              <>
                <h3 className="sav-sms-title">Message personnalisé</h3>
                <textarea
                  className="sav-sms-textarea"
                  value={smsCustomText}
                  onChange={(e) => setSmsCustomText(e.target.value)}
                  placeholder="Rédigez votre message..."
                />
                <p className="sav-sms-hint">Le nom et le téléphone du magasin seront ajoutés automatiquement à la fin.</p>
                <div className="row">
                  <button className="sav-btn" onClick={() => setSmsStep("templates")}>Retour</button>
                  <button className="sav-btn primary" onClick={sendCustomSms} disabled={!smsCustomText.trim()}>
                    Ouvrir l'application SMS
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {current && printMode === "ticket" && (
        <div className="sav-print-sheet sav-print-only">
          {current.ean14 && (
            <div className="psheet-barcode">
              <Barcode digits={current.ean14} widthMm={55} heightMm={14} />
              <div className="psheet-ean-digits">{current.ean14}</div>
            </div>
          )}
          <h2>Fiche de prise en charge — {current.numero}</h2>
          <p style={{ fontSize: 12, color: "#000" }}>Date : {formatDate(current.createdAt || Date.now())}</p>
          <div className="pgrid">
            <div><span className="k">Nom</span>{current.nom}</div>
            <div><span className="k">Téléphone</span>{current.telephone}</div>
            {current.email && current.email.trim() && (
              <div><span className="k">Email</span>{current.email}</div>
            )}
            {current.motDePasse && current.motDePasse.trim() && (
              <div><span className="k">Mot de passe</span>{current.motDePasse}</div>
            )}
            {current.codeDeverrouillage && current.codeDeverrouillage.trim() && (
              <div><span className="k">Code déverrouillage</span>{current.codeDeverrouillage}</div>
            )}
            <div><span className="k">Marque / modèle</span>{current.marqueModele}</div>
            <div><span className="k">N° IMEI / Série</span>{current.imei}</div>
            <div><span className="k">État du matériel</span>{current.etat}{current.etat === "Autres" ? ` (${current.etatAutresTexte})` : ""}</div>
            {current.total && String(current.total).trim() && (
              <div><span className="k">Total</span>{current.total}</div>
            )}
            {current.priseEnCharge && String(current.priseEnCharge).trim() && (
              <div><span className="k">Prise en charge à déduire</span>{current.priseEnCharge}</div>
            )}
          </div>
          {current.schema && current.schema.length > 0 && (
            <div style={{ margin: "10px 0" }}>
              <span style={{ color: "#000", fontSize: 13, fontWeight: 600 }}>Schéma de déverrouillage :</span>
              <div style={{ marginTop: 6 }}>
                <PatternLock value={current.schema} readOnly size={110} monochrome />
              </div>
            </div>
          )}
          {current.taches && Object.keys(current.taches).length > 0 && (
            <div style={{ margin: "12px 0" }}>
              <span style={{ color: "#000", fontSize: 13, fontWeight: 600 }}>Interventions à prévoir :</span>
              <div className="pck" style={{ marginTop: 6 }}>
                {TASK_ITEMS.map((t) => (
                  <div key={t.key}>{t.label} : {current.taches[t.key] || "-"}</div>
                ))}
              </div>
              {current.taches.installOs && current.installOsDetail && (
                <p style={{ fontSize: 12, fontStyle: "italic", margin: "6px 0 0" }}>
                  Install Os - précision : {current.installOsDetail}
                </p>
              )}
              {current.taches.imprimante && current.imprimanteDetail && (
                <p style={{ fontSize: 12, fontStyle: "italic", margin: "6px 0 0" }}>
                  Imprimante - précision : {current.imprimanteDetail}
                </p>
              )}
            </div>
          )}
          {current.panne && current.panne.trim() && (
            <div style={{ border: "1px solid #000", borderRadius: 4, padding: "8px 10px", margin: "10px 0" }}>
              <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>Panne constatée</div>
              <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap" }}>{current.panne}</div>
            </div>
          )}
          {current.diagnostic && current.diagnostic.trim() && (
            <div style={{ border: "1px solid #000", borderRadius: 4, padding: "8px 10px", margin: "10px 0" }}>
              <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>Diagnostic / Intervention</div>
              <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap" }}>{current.diagnostic}</div>
            </div>
          )}
          {(ACCESSOIRES.some((a) => current.accessoires[a.key]) || current.accessoires.autres) && (
            <p><span style={{ color: "#000", fontWeight: 600 }}>Accessoires : </span>
              {ACCESSOIRES.filter((a) => current.accessoires[a.key]).map((a) => a.label).join(", ")}
              {current.accessoires.autres ? `, Autres (${current.accessoires.autresTexte})` : ""}
            </p>
          )}
          {current.remarque && current.remarque.trim() && (
            <div style={{ border: "1px solid #000", borderRadius: 4, padding: "8px 10px", margin: "10px 0" }}>
              <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>Remarque précision</div>
              <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap" }}>{current.remarque}</div>
            </div>
          )}
          {current.checkup && Object.keys(current.checkup).length > 0 && (
            <div className="pck">
              {CHECKUP_ITEMS.map((c) => (
                <div key={c.key}>{c.label} : {current.checkup[c.key] || "—"}</div>
              ))}
            </div>
          )}
          <div className="pfooter">
            <p><strong>Devis et prise en charge :</strong> le montant du devis ou des frais de prise en charge sera déduit du montant total de la réparation si celle-ci est effectuée par nos soins.</p>
            <p><strong>Données personnelles :</strong> nous déclinons toute responsabilité en cas de perte, d'altération ou d'inaccessibilité des données présentes sur l'appareil. Le client est invité à effectuer, dans la mesure du possible, une sauvegarde complète de ses données sur un support externe avant tout dépôt ou envoi de matériel.</p>
            <p><strong>Éléments endommagés :</strong> lors du démontage, des éléments préalablement fragilisés, usés ou endommagés peuvent être découverts. Nous ne saurions être tenus responsables des dommages ou dysfonctionnements résultant de cet état préexistant. Toute réparation supplémentaire rendue nécessaire fera l'objet d'un devis complémentaire avant intervention.</p>
            <p><strong>Imprimantes et consommables compatibles :</strong> en cas d'utilisation de consommables compatibles, un jeu de consommables d'origine pourra être installé afin d'effectuer les tests et/ou le diagnostic de l'imprimante. Le coût de ces consommables reste entièrement à la charge du client, quel que soit le résultat des tests ou de la réparation.</p>
          </div>
        </div>
      )}

      {current && printMode === "label" && (
        <div className="sav-print-label sav-print-only">
          {(() => {
            const { code, date } = splitNumeroForLabel(current.numero);
            return (
              <>
                <div className="lbl-num">{code}</div>
                {date && <div className="lbl-date">{date}</div>}
              </>
            );
          })()}
          <div className="lbl-nom">{current.nom || "Sans nom"}</div>
          <div className="lbl-modele">{current.marqueModele}</div>
          {current.ean14 && (() => {
            // La taille du code-barres s'adapte à la largeur du format
            // choisi (ex. plus grand et lisible sur un POS80 de 80mm,
            // plus compact sur une petite étiquette de 40mm).
            const barcodeW = Math.max(28, Math.min(labelSize.w * 0.55, 60));
            const barcodeH = Math.round(barcodeW * 0.22 * 10) / 10;
            return (
              <div className="lbl-barcode">
                <Barcode digits={current.ean14} widthMm={barcodeW} heightMm={barcodeH} />
                <div className="lbl-ean-digits">{current.ean14}</div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
