/**
 * KoraClient — Kora paymaster integration for gasless Solana transactions.
 *
 * Reference: https://launch.solana.com/docs/kora/operators
 * Reference: https://launch.solana.com/docs/kora/json-rpc-api
 *
 * HOW KORA WORKS:
 *   1. Agent builds a transaction (without fee payer set)
 *   2. KoraClient calls kora_estimateFee → gets fee estimate in SPL tokens
 *   3. Agent adds token fee payment instruction to transaction
 *   4. Agent signs the transaction (partial signature)
 *   5. KoraClient calls kora_signAndSendTransaction → Kora adds feepayer sig + broadcasts
 *   6. Users/agents never need SOL for gas — only tokens
 *
 * KORA JSON-RPC METHODS USED:
 *   kora_estimateFee            — estimate fee in SPL tokens
 *   kora_signAndSendTransaction — Kora co-signs and broadcasts
 *   kora_getSupportedTokens     — list accepted payment tokens
 *   kora_getHealth              — node health check
 */

const fetch = require("node-fetch");
const { Transaction } = require("@solana/web3.js");
const bs58 = require("bs58");

class KoraClient {
  /**
   * @param {object} opts
   * @param {string} opts.baseUrl   - Kora node URL (e.g. http://localhost:8080)
   * @param {string} [opts.token]   - Bearer auth token if configured in kora.toml
   */
  constructor({ baseUrl = "http://localhost:8080", token = null } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.token = token;
    this._requestId = 0;
  }

  // ─── JSON-RPC Core ────────────────────────────────────────────────────────

  async _rpc(method, params = []) {
    const id = ++this._requestId;
    const headers = { "Content-Type": "application/json" };
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;

    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });

    let response;
    try {
      response = await fetch(`${this.baseUrl}`, {
        method: "POST",
        headers,
        body,
        timeout: 15000,
      });
    } catch (e) {
      throw new Error(`Kora RPC connection failed (${this.baseUrl}): ${e.message}`);
    }

    const json = await response.json();
    if (json.error) {
      throw new Error(`Kora RPC error [${json.error.code}]: ${json.error.message}`);
    }
    return json.result;
  }

  // ─── Kora API Methods ─────────────────────────────────────────────────────

  /**
   * Check Kora node health.
   * Use before sending transactions to ensure node is responsive.
   */
  async getHealth() {
    try {
      const result = await this._rpc("kora_getHealth");
      return { ok: true, status: result };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /**
   * Get list of SPL tokens Kora accepts as fee payment.
   * @returns {Array<{ mint, symbol, decimals }>}
   */
  async getSupportedTokens() {
    return this._rpc("kora_getSupportedTokens");
  }

  /**
   * Estimate the fee for a transaction in SPL tokens.
   * @param {string} serializedTx - Base64 serialized transaction
   * @param {string} paymentMint  - SPL token mint to pay fee in
   * @returns {{ fee: string, mint: string, decimals: number }}
   */
  async estimateFee(serializedTx, paymentMint) {
    return this._rpc("kora_estimateFee", [serializedTx, paymentMint]);
  }

  /**
   * Submit a partially-signed transaction to Kora for co-signing and broadcast.
   * Kora adds fee payer signature and sends to the network.
   *
   * @param {string} serializedTx - Base64 serialized signed transaction
   * @returns {string} transaction signature
   */
  async signAndSend(serializedTx) {
    return this._rpc("kora_signAndSendTransaction", [serializedTx]);
  }

  // ─── High-Level Helper ────────────────────────────────────────────────────

  /**
   * Full gasless flow: serialize → sign → submit via Kora.
   * Called by AgentWallet.signAndSendGasless().
   *
   * @param {Transaction} transaction - Built transaction (feePayer NOT set — Kora sets it)
   * @param {Keypair} signerKeypair   - Agent keypair (signs content, not fees)
   * @returns {string} confirmed transaction signature
   */
  async sponsorAndSend(transaction, signerKeypair) {
    // Health check first
    const health = await this.getHealth();
    if (!health.ok) {
      throw new Error(`Kora node unhealthy: ${health.error}`);
    }

    // Agent signs the transaction (partial — feePayer sig comes from Kora)
    transaction.partialSign(signerKeypair);

    // Serialize to base64 for JSON-RPC transport
    const serialized = transaction.serialize({
      requireAllSignatures: false, // feePayer sig not yet added
      verifySignatures: false,
    }).toString("base64");

    // Kora co-signs and broadcasts
    const sig = await this.signAndSend(serialized);
    return sig;
  }

  // ─── Mock Mode (Kora not running) ─────────────────────────────────────────

  /**
   * Mock gasless send for devnet testing without a running Kora node.
   * Falls back to standard sendAndConfirmTransaction.
   */
  async mockSponsorAndSend(transaction, signerKeypair, connection) {
    const { sendAndConfirmTransaction } = require("@solana/web3.js");
    console.log("[KoraClient] MOCK MODE — simulating gasless tx with agent keypair");
    transaction.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    transaction.feePayer = signerKeypair.publicKey;
    return sendAndConfirmTransaction(connection, transaction, [signerKeypair]);
  }
}

module.exports = { KoraClient };
