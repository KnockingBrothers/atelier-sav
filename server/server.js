import express from "express";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";
import net from "net";
import { buildLabel, isAllowedPrinterIp } from "./escpos.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const db = new Database(path.join(__dirname, "atelier-sav.db"));

// Réglages de performance SQLite :
//  - WAL : les lectures ne bloquent plus les écritures (plusieurs postes en
//    même temps) et les écritures sont bien plus rapides et moins
//    éprouvantes pour la carte SD d'un Raspberry Pi ;
//  - synchronous NORMAL : sûr en mode WAL (aucune corruption possible, au
//    pire les toutes dernières secondes sont perdues en cas de coupure
//    électrique) ;
//  - busy_timeout : attend jusqu'à 5 s au lieu d'échouer si la base est
//    occupée ;
//  - cache et fichiers temporaires en mémoire.
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("busy_timeout = 5000");
db.pragma("cache_size = -16000"); // 16 Mo
db.pragma("temp_store = MEMORY");
db.pragma("wal_autocheckpoint = 1000");

db.exec(`
  CREATE TABLE IF NOT EXISTS storage (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )
`);

// Requêtes préparées une seule fois (plus rapide que de les recompiler à
// chaque appel). Les listes par préfixe utilisent un intervalle de clés
// (key >= préfixe AND key < préfixe+) qui exploite l'index de la clé
// primaire, contrairement à LIKE qui parcourait toute la table.
const stmts = {
  get: db.prepare("SELECT value FROM storage WHERE key = ?"),
  set: db.prepare(
    "INSERT INTO storage (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ),
  del: db.prepare("DELETE FROM storage WHERE key = ?"),
  keys: db.prepare("SELECT key FROM storage WHERE key >= ? AND key < ? ORDER BY key"),
  all: db.prepare("SELECT key, value FROM storage WHERE key >= ? AND key < ? ORDER BY key"),
};
// Borne haute d'un intervalle de préfixe : le préfixe avec son dernier
// caractère incrémenté ("sav:ticket:" -> "sav:ticket;").
function prefixRange(prefix) {
  const p = String(prefix || "");
  if (p === "") return ["", "\uffff"];
  return [p, p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1)];
}

// Maintenance quotidienne : met à jour les statistiques de l'optimiseur et
// ramène le fichier -wal à zéro (sans bloquer les utilisateurs).
function maintenance() {
  try {
    db.pragma("optimize");
    db.pragma("wal_checkpoint(TRUNCATE)");
  } catch (e) {
    console.error("Maintenance base :", e.message);
  }
}
maintenance();
setInterval(maintenance, 24 * 60 * 60 * 1000).unref();

// Arrêt propre : ferme la base (ce qui fusionne le fichier -wal dans le
// fichier principal) quand pm2 arrête ou redémarre l'application.
function shutdown() {
  try { db.close(); } catch {}
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const app = express();
app.use(express.json({ limit: "5mb" }));

// Liste les clés (fiches) qui commencent par un préfixe donné
app.get("/api/storage", (req, res) => {
  const [lo, hi] = prefixRange(req.query.prefix);
  res.json({ keys: stmts.keys.all(lo, hi).map((r) => r.key) });
});

// Renvoie toutes les fiches d'un préfixe en UNE seule requête (clés et
// valeurs). Remplace une requête par fiche : la synchronisation toutes les
// 20 secondes est beaucoup plus légère pour le serveur, le réseau et les
// téléphones.
app.get("/api/storage-bulk", (req, res) => {
  const [lo, hi] = prefixRange(req.query.prefix);
  res.json({ items: stmts.all.all(lo, hi) });
});

// Lit une fiche
app.get("/api/storage/:key", (req, res) => {
  const row = stmts.get.get(req.params.key);
  if (!row) return res.status(404).json({ error: "not_found" });
  res.json({ key: req.params.key, value: row.value });
});

// Crée ou met à jour une fiche
app.put("/api/storage/:key", (req, res) => {
  const { value } = req.body || {};
  if (typeof value !== "string") return res.status(400).json({ error: "value_required" });
  stmts.set.run(req.params.key, value);
  res.json({ key: req.params.key, value });
});

// Supprime une fiche
app.delete("/api/storage/:key", (req, res) => {
  stmts.del.run(req.params.key);
  res.json({ deleted: true });
});

// Verrou de fiche : une fiche n'est ouverte que sur un poste à la fois.
// Priorité : Android > PC. À priorité égale, le dernier poste qui ouvre la
// fiche gagne : l'autre poste enregistre puis ferme sa fiche. Un PC ne peut
// pas ouvrir une fiche tenue par un Android (refusé). Tout est en mémoire :
// chaque poste renvoie un signal toutes les 5 s, le verrou expire après 20 s
// sans signal (onglet fermé, batterie vide...).
const LOCK_TTL = 20000;
const locks = new Map(); // ticketId -> { clientId, android, at }

function sweepLocks(now) {
  for (const [id, l] of locks) if (now - l.at > LOCK_TTL) locks.delete(id);
}

// { ticketId, clientId, android, acquire }
//  - acquire : ouverture de la fiche (prend le verrou si la priorité le permet)
//  - sinon : signal de présence ; répond locked:true si un autre poste a pris
//    le verrou (la fiche doit alors être fermée).
app.post("/api/lock", (req, res) => {
  const { ticketId, clientId, android, acquire } = req.body || {};
  if (typeof ticketId !== "string" || typeof clientId !== "string" || ticketId.length > 100 || clientId.length > 100) {
    return res.status(400).json({ error: "parametres_invalides" });
  }
  const now = Date.now();
  sweepLocks(now);
  const isAndroid = !!android;
  const lock = locks.get(ticketId);
  const heldByOther = !!lock && lock.clientId !== clientId;
  if (acquire) {
    if (heldByOther && lock.android && !isAndroid) {
      return res.json({ ok: false, locked: true, byAndroid: true });
    }
    locks.set(ticketId, { clientId, android: isAndroid, at: now });
    return res.json({ ok: true, locked: false, others: heldByOther });
  }
  if (heldByOther) return res.json({ ok: false, locked: true, byAndroid: lock.android });
  locks.set(ticketId, { clientId, android: isAndroid, at: now });
  res.json({ ok: true, locked: false });
});

app.post("/api/unlock", (req, res) => {
  const { ticketId, clientId } = req.body || {};
  if (typeof ticketId === "string" && typeof clientId === "string") {
    const lock = locks.get(ticketId);
    if (lock && lock.clientId === clientId) locks.delete(ticketId);
  }
  res.json({ ok: true });
});

// Impression directe d'une étiquette POS80 : le serveur envoie les
// commandes ESC/POS à l'imprimante réseau (port TCP 9100, adresse du
// réseau local uniquement), coupe comprise.
app.post("/api/print", (req, res) => {
  const { ip, label } = req.body || {};
  if (!isAllowedPrinterIp(ip)) return res.status(400).json({ error: "ip_invalide" });
  if (!label || typeof label !== "object") return res.status(400).json({ error: "label_requis" });
  const data = buildLabel(label);
  let answered = false;
  const reply = (status, body) => {
    if (answered) return;
    answered = true;
    res.status(status).json(body);
  };
  const socket = net.createConnection({ host: String(ip).trim(), port: 9100 });
  socket.setTimeout(5000);
  socket.on("connect", () => socket.end(data));
  socket.on("close", (hadError) => { if (!hadError) reply(200, { ok: true }); });
  socket.on("timeout", () => { socket.destroy(); reply(504, { error: "imprimante_injoignable" }); });
  socket.on("error", () => reply(502, { error: "imprimante_injoignable" }));
});

// Sert l'application construite (npm run build) pour tous les autres chemins
const distPath = path.join(__dirname, "..", "dist");
app.use(express.static(distPath));
app.get("*", (req, res) => {
  res.sendFile(path.join(distPath, "index.html"));
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Atelier SAV — serveur démarré sur le port ${PORT}`);
});
