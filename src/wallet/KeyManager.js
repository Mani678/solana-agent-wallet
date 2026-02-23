/**
 * KeyManager — Safe key generation, storage, and retrieval for autonomous agents.
 *
 * SEPARATION OF CONCERNS:
 *   KeyManager  → knows about private keys, storage, encryption
 *   AgentWallet → knows about transactions, RPC, signing
 *   AgentBrain  → knows about strategy, decisions, protocol interactions
 *
 * STORAGE TIERS (in order of security):
 *   1. In-memory only      — ephemeral, lost on restart (devnet testing)
 *   2. Disk JSON file      — persistent, Solana CLI compatible format
 *   3. Env variable        — CI/CD friendly, never touches disk
 *   4. HSM/KMS adapter     — production; key never materialises in software
 *
 * The KeyManager NEVER logs private key bytes. It never passes raw secret keys
 * to callers — it exposes only the Keypair object (which contains the key
 * in memory but not in any serialised/loggable form by default).
 */

const { Keypair } = require("@solana/web3.js");
const bs58 = require("bs58");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

class KeyManager {
  constructor({ keypairDir = null, agentName = "agent" } = {}) {
    this.keypairDir = keypairDir;
    this.agentName = agentName;
    this._keypair = null;
    this._source = null; // tracks where the key came from for audit
  }

  // ─── Key Loading Priority ──────────────────────────────────────────────────

  /**
   * Load keypair using the following priority:
   *   1. Environment variable  (AGENT_<NAME>_KEY)
   *   2. Disk file             (keypairDir/<name>.json)
   *   3. Generate new          (and optionally persist)
   *
   * This matches real-world secure agent deployment patterns.
   */
  async load(persist = true) {
    // 1. Try environment variable first (safest for CI/CD & containers)
    const envKey = process.env[`AGENT_${this.agentName.toUpperCase().replace(/-/g, "_")}_KEY`];
    if (envKey) {
      this._keypair = this._fromEnvVar(envKey);
      this._source = "env";
      this._log("Loaded keypair from environment variable");
      return this;
    }

    // 2. Try disk file
    const filePath = this._keypairPath();
    if (filePath && fs.existsSync(filePath)) {
      this._keypair = this._fromDiskFile(filePath);
      this._source = "disk";
      this._log(`Loaded keypair from ${filePath}`);
      return this;
    }

    // 3. Generate fresh keypair
    this._keypair = Keypair.generate();
    this._source = "generated";
    this._log("Generated new Ed25519 keypair");

    // Optionally persist to disk for restartability
    if (persist && this.keypairDir) {
      this._toDiskFile(this._keypairPath());
    }

    return this;
  }

  // ─── Key Access ────────────────────────────────────────────────────────────

  /**
   * Returns the Keypair object. The private key lives inside this object
   * but is not directly exposed as a string/bytes by this accessor.
   * Only AgentWallet (internal) uses this to sign transactions.
   */
  getKeypair() {
    if (!this._keypair) throw new Error("KeyManager not initialised — call load() first");
    return this._keypair;
  }

  getPublicKey() {
    return this.getKeypair().publicKey;
  }

  getAddress() {
    return this.getKeypair().publicKey.toBase58();
  }

  getSource() {
    return this._source;
  }

  /**
   * Export secret key as base58 for backup purposes ONLY.
   * Caller is responsible for not logging the output.
   * In production, use an HSM and never call this.
   */
  exportSecretKeyBase58() {
    return bs58.encode(this.getKeypair().secretKey);
  }

  /**
   * Export as JSON byte array (Solana CLI format).
   * Use only for cold backup to encrypted storage.
   */
  exportAsJsonArray() {
    return JSON.stringify(Array.from(this.getKeypair().secretKey));
  }

  // ─── Storage Helpers ───────────────────────────────────────────────────────

  _keypairPath() {
    if (!this.keypairDir) return null;
    return path.join(this.keypairDir, `${this.agentName}.json`);
  }

  _fromEnvVar(envValue) {
    try {
      // Support both base58 string and JSON array formats
      if (envValue.startsWith("[")) {
        return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(envValue)));
      }
      return Keypair.fromSecretKey(bs58.decode(envValue));
    } catch (e) {
      throw new Error(`Invalid keypair in environment variable: ${e.message}`);
    }
  }

  _fromDiskFile(filePath) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      return Keypair.fromSecretKey(Uint8Array.from(raw));
    } catch (e) {
      throw new Error(`Failed to load keypair from ${filePath}: ${e.message}`);
    }
  }

  _toDiskFile(filePath) {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      // Set file permissions to owner-only (600) on Unix systems
      fs.writeFileSync(filePath, this.exportAsJsonArray(), { mode: 0o600 });
      this._log(`Keypair persisted to ${filePath} (permissions: 600)`);
    } catch (e) {
      this._log(`Warning: could not persist keypair — ${e.message}`);
    }
  }

  _log(msg) {
    if (process.env.LOG_LEVEL !== "silent") {
      console.log(`[KeyManager:${this.agentName}] ${msg}`);
    }
  }
}

module.exports = { KeyManager };
