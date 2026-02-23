/**
 * AgentWallet v2 — Autonomous Solana wallet with full RPC coverage.
 *
 * NEW in v2 (aligned with Solana docs + Kora):
 *   ✅ Transaction simulation (simulateTransaction) before every broadcast
 *   ✅ Dynamic priority fees (getRecentPrioritizationFees)
 *   ✅ WebSocket account subscriptions (accountSubscribe)
 *   ✅ Kora gasless transaction support
 *   ✅ KeyManager separation (wallet does NOT manage keys directly)
 *   ✅ Commitment level controls (processed / confirmed / finalized)
 *   ✅ Full transaction lifecycle logging for audit
 *
 * SEPARATION OF RESPONSIBILITIES:
 *   KeyManager  → key generation, storage, loading from env/disk/HSM
 *   AgentWallet → RPC calls, transaction building, signing, broadcasting
 *   AgentBrain  → strategy decisions (what to do)
 *   KoraClient  → gasless fee sponsorship
 */

const {
  Connection,
  PublicKey,
  Transaction,
  SystemProgram,
  LAMPORTS_PER_SOL,
  sendAndConfirmTransaction,
  ComputeBudgetProgram,
  clusterApiUrl,
} = require("@solana/web3.js");
const {
  getOrCreateAssociatedTokenAccount,
  createTransferInstruction,
  getMint,
  TOKEN_PROGRAM_ID,
} = require("@solana/spl-token");
const { KeyManager } = require("./KeyManager");
const { KoraClient } = require("../kora/KoraClient");

class AgentWallet {
  /**
   * @param {object} opts
   * @param {KeyManager} opts.keyManager      - Injected key manager (required)
   * @param {string}  [opts.cluster]          - Solana cluster
   * @param {string}  [opts.rpcUrl]           - Custom RPC URL (overrides cluster)
   * @param {string}  [opts.commitment]       - Commitment level
   * @param {boolean} [opts.simulate]         - Simulate txns before sending (default: true)
   * @param {boolean} [opts.priorityFees]     - Auto-set priority fees (default: true)
   * @param {KoraClient} [opts.koraClient]    - Kora paymaster client (optional)
   */
  constructor({
    keyManager,
    cluster = "devnet",
    rpcUrl = null,
    commitment = "confirmed",
    simulate = true,
    priorityFees = true,
    koraClient = null,
  } = {}) {
    if (!keyManager) throw new Error("AgentWallet requires a KeyManager instance");

    this.keyManager = keyManager;
    this.name = keyManager.agentName;
    this.cluster = cluster;
    this.commitment = commitment;
    this.simulate = simulate;
    this.priorityFees = priorityFees;
    this.koraClient = koraClient;

    const endpoint = rpcUrl || clusterApiUrl(cluster);
    this.connection = new Connection(endpoint, commitment);

    // WebSocket connection for event subscriptions
    this._wsSubscriptions = new Map(); // subscriptionId → { type, callback }

    // Audit log — all signed transactions are recorded
    this._txLog = [];
  }

  // ─── Identity ─────────────────────────────────────────────────────────────

  get publicKey() { return this.keyManager.getPublicKey(); }
  get address()   { return this.keyManager.getAddress(); }

  // ─── Balance (RPC: getBalance, getTokenAccountBalance) ────────────────────

  async getSOLBalance() {
    const lamports = await this.connection.getBalance(this.publicKey);
    return lamports / LAMPORTS_PER_SOL;
  }

  async getSPLBalance(mintAddress) {
    try {
      const mint = new PublicKey(mintAddress);
      const accounts = await this.connection.getTokenAccountsByOwner(
        this.publicKey, { mint }
      );
      if (!accounts.value.length) return 0;
      const info = await this.connection.getTokenAccountBalance(
        accounts.value[0].pubkey
      );
      return Number(info.value.uiAmount);
    } catch { return 0; }
  }

  // ─── Priority Fees (RPC: getRecentPrioritizationFees) ─────────────────────

  /**
   * Fetch recent priority fees and return a safe estimate.
   * Uses 75th percentile of recent fees to balance cost vs inclusion speed.
   */
  async _getEstimatedPriorityFee() {
    try {
      const fees = await this.connection.getRecentPrioritizationFees();
      if (!fees || fees.length === 0) return 1000; // fallback: 1000 microLamports

      const sorted = fees
        .map(f => f.prioritizationFee)
        .filter(f => f > 0)
        .sort((a, b) => a - b);

      if (sorted.length === 0) return 1000;

      // 75th percentile
      const idx = Math.floor(sorted.length * 0.75);
      return sorted[idx] || 1000;
    } catch {
      return 1000; // safe fallback
    }
  }

  /**
   * Add compute budget instructions for priority fees.
   * This is added to EVERY transaction when priorityFees=true.
   */
  async _addPriorityFeeInstructions(transaction) {
    const microLamports = await this._getEstimatedPriorityFee();
    const computeUnits = 200_000; // conservative estimate

    transaction.add(
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
      ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits })
    );

    this._log(`Priority fee: ${microLamports} microLamports/CU`);
    return transaction;
  }

  // ─── Transaction Simulation (RPC: simulateTransaction) ────────────────────

  /**
   * Simulate a transaction BEFORE broadcasting.
   * Catches errors, insufficient balance, and program failures without
   * spending SOL or consuming a blockhash slot.
   *
   * @returns {{ ok: boolean, logs: string[], error: string|null, unitsConsumed: number }}
   */
  async simulateTransaction(transaction) {
    try {
      // Simulation requires a recent blockhash but doesn't consume it
      const { blockhash } = await this.connection.getLatestBlockhash();
      transaction.recentBlockhash = blockhash;
      transaction.feePayer = this.publicKey;

      const result = await this.connection.simulateTransaction(transaction, [
        this.keyManager.getKeypair(),
      ]);

      const sim = result.value;
      const ok = sim.err === null;

      if (!ok) {
        this._log(`⚠️  Simulation FAILED: ${JSON.stringify(sim.err)}`);
        if (sim.logs) sim.logs.forEach(l => this._log(`  log: ${l}`));
      } else {
        this._log(`✅ Simulation OK — ${sim.unitsConsumed ?? "?"} CU consumed`);
      }

      return {
        ok,
        logs: sim.logs || [],
        error: sim.err ? JSON.stringify(sim.err) : null,
        unitsConsumed: sim.unitsConsumed || 0,
      };
    } catch (e) {
      this._log(`Simulation error: ${e.message}`);
      return { ok: false, logs: [], error: e.message, unitsConsumed: 0 };
    }
  }

  // ─── Core Sign + Send ─────────────────────────────────────────────────────

  /**
   * Full transaction pipeline:
   *   1. Optionally add priority fee instructions
   *   2. Simulate (if enabled) — abort if simulation fails
   *   3. Set blockhash + feePayer
   *   4. Sign with KeyManager keypair (autonomous — no human input)
   *   5. Broadcast and confirm
   *   6. Log to audit trail
   */
  async signAndSend(transaction, { skipSimulation = false, label = "tx" } = {}) {
    if (this.priorityFees) {
      await this._addPriorityFeeInstructions(transaction);
    }

    if (this.simulate && !skipSimulation) {
      const sim = await this.simulateTransaction(transaction);
      if (!sim.ok) {
        throw new Error(`Transaction simulation failed: ${sim.error}\nLogs: ${sim.logs.slice(-3).join(" | ")}`);
      }
    }

    transaction.recentBlockhash = (
      await this.connection.getLatestBlockhash()
    ).blockhash;
    transaction.feePayer = this.publicKey;

    // Autonomous signing — no manual approval step
    const sig = await sendAndConfirmTransaction(
      this.connection,
      transaction,
      [this.keyManager.getKeypair()],
      { commitment: this.commitment }
    );

    // Audit log entry
    const logEntry = {
      label,
      sig,
      ts: new Date().toISOString(),
      agent: this.name,
      cluster: this.cluster,
    };
    this._txLog.push(logEntry);
    this._log(`✅ ${label} confirmed | ${sig}`);
    return sig;
  }

  /**
   * Gasless transaction via Kora paymaster.
   * Agent signs the payload; Kora adds the fee payer signature and broadcasts.
   * Agent does NOT need SOL to pay fees — only tokens for the Kora fee.
   */
  async signAndSendGasless(transaction, { label = "gasless-tx" } = {}) {
    if (!this.koraClient) throw new Error("KoraClient not configured on this wallet");

    if (this.simulate) {
      const sim = await this.simulateTransaction(transaction);
      if (!sim.ok) throw new Error(`Gasless simulation failed: ${sim.error}`);
    }

    const sig = await this.koraClient.sponsorAndSend(
      transaction,
      this.keyManager.getKeypair()
    );

    this._txLog.push({ label, sig, ts: new Date().toISOString(), agent: this.name, gasless: true });
    this._log(`✅ ${label} (gasless) confirmed | ${sig}`);
    return sig;
  }

  /**
   * Offline signing only — returns signed transaction without broadcasting.
   * Use for multi-sig flows or deferred execution.
   */
  signOffline(transaction) {
    transaction.sign(this.keyManager.getKeypair());
    return transaction;
  }

  // ─── SOL Transfer ─────────────────────────────────────────────────────────

  async sendSOL(toAddress, amountSOL) {
    const lamports = Math.round(amountSOL * LAMPORTS_PER_SOL);
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: this.publicKey,
        toPubkey: new PublicKey(toAddress),
        lamports,
      })
    );
    return this.signAndSend(tx, { label: `sendSOL:${amountSOL}→${toAddress.slice(0,8)}` });
  }

  // ─── SPL Token Transfer ───────────────────────────────────────────────────

  async sendSPL(mintAddress, toAddress, amount) {
    const mint = new PublicKey(mintAddress);
    const mintInfo = await getMint(this.connection, mint);
    const rawAmount = BigInt(Math.round(amount * 10 ** mintInfo.decimals));

    const senderATA = await getOrCreateAssociatedTokenAccount(
      this.connection, this.keyManager.getKeypair(), mint, this.publicKey
    );
    const recipientATA = await getOrCreateAssociatedTokenAccount(
      this.connection, this.keyManager.getKeypair(), mint, new PublicKey(toAddress)
    );

    const tx = new Transaction().add(
      createTransferInstruction(
        senderATA.address, recipientATA.address,
        this.publicKey, rawAmount, [], TOKEN_PROGRAM_ID
      )
    );
    return this.signAndSend(tx, { label: `sendSPL:${amount}→${toAddress.slice(0,8)}` });
  }

  // ─── WebSocket Subscriptions (RPC: accountSubscribe) ─────────────────────

  /**
   * Subscribe to real-time balance changes on this wallet.
   * Agent can REACT to incoming funds instead of polling.
   *
   * @param {function} callback - Called with { lamports, data } on change
   * @returns {number} subscriptionId (use to unsubscribe)
   */
  subscribeToBalance(callback) {
    const subId = this.connection.onAccountChange(
      this.publicKey,
      (accountInfo) => {
        const sol = accountInfo.lamports / LAMPORTS_PER_SOL;
        this._log(`🔔 Balance update: ${sol.toFixed(6)} SOL`);
        callback({ sol, lamports: accountInfo.lamports, accountInfo });
      },
      this.commitment
    );
    this._wsSubscriptions.set(subId, { type: "balance", callback });
    this._log(`WebSocket subscribed to balance changes (sub: ${subId})`);
    return subId;
  }

  /**
   * Subscribe to any account by address.
   * Useful for monitoring pool/protocol state in real time.
   */
  subscribeToAccount(address, callback) {
    const pubkey = new PublicKey(address);
    const subId = this.connection.onAccountChange(pubkey, callback, this.commitment);
    this._wsSubscriptions.set(subId, { type: "account", address, callback });
    this._log(`WebSocket subscribed to account ${address.slice(0,8)}... (sub: ${subId})`);
    return subId;
  }

  /**
   * Subscribe to transaction signature confirmation.
   * Agent receives a callback the moment a tx is confirmed.
   */
  subscribeToSignature(signature, callback) {
    const subId = this.connection.onSignature(
      signature,
      (result) => {
        const ok = !result.err;
        this._log(`🔔 Signature ${signature.slice(0,16)}... ${ok ? "confirmed" : "failed"}`);
        callback({ ok, err: result.err, signature });
      },
      this.commitment
    );
    this._wsSubscriptions.set(subId, { type: "signature", signature, callback });
    return subId;
  }

  /**
   * Remove all WebSocket subscriptions. Call on agent shutdown.
   */
  async unsubscribeAll() {
    for (const [subId] of this._wsSubscriptions) {
      try {
        await this.connection.removeAccountChangeListener(subId);
      } catch { /* already removed */ }
    }
    this._wsSubscriptions.clear();
    this._log("All WebSocket subscriptions removed");
  }

  // ─── Airdrop (devnet only) ────────────────────────────────────────────────

  async requestAirdrop(amountSOL = 1) {
    if (this.cluster !== "devnet") throw new Error("Airdrop only on devnet");
    const sig = await this.connection.requestAirdrop(
      this.publicKey, amountSOL * LAMPORTS_PER_SOL
    );
    await this.connection.confirmTransaction(sig, "confirmed");
    this._log(`💧 Airdropped ${amountSOL} SOL`);
    return sig;
  }

  // ─── Transaction History (RPC: getSignaturesForAddress) ──────────────────

  async getTransactionHistory(limit = 10) {
    return this.connection.getSignaturesForAddress(this.publicKey, { limit });
  }

  // ─── Audit Log ────────────────────────────────────────────────────────────

  getTxLog() { return [...this._txLog]; }
  clearTxLog() { this._txLog = []; }

  // ─── Utility ─────────────────────────────────────────────────────────────

  _log(msg) {
    if (process.env.LOG_LEVEL !== "silent") {
      console.log(`[Wallet:${this.name}] ${msg}`);
    }
  }

  toString() {
    return `AgentWallet(${this.name} | ${this.address} | ${this.cluster})`;
  }
}

module.exports = { AgentWallet };
