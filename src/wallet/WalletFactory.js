/**
 * WalletFactory — creates fully wired AgentWallet instances.
 *
 * This is the single entry point for creating wallets in the system.
 * It handles: KeyManager initialisation, KoraClient setup, and
 * environment-based configuration — so callers never need to wire
 * these manually.
 *
 * USAGE:
 *   const wallet = await WalletFactory.create({ name: "trading-bot" });
 *   const gaslessWallet = await WalletFactory.createGasless({ name: "bot" });
 */

const { KeyManager } = require("./KeyManager");
const { AgentWallet } = require("./AgentWallet");
const { KoraClient } = require("../kora/KoraClient");

class WalletFactory {
  /**
   * Create a standard wallet (agent pays its own SOL fees).
   */
  static async create({
    name = "agent",
    cluster = process.env.SOLANA_CLUSTER || "devnet",
    rpcUrl = process.env.SOLANA_RPC_URL || null,
    keypairDir = process.env.KEYPAIR_DIR || null,
    simulate = true,
    priorityFees = true,
    persist = true,
  } = {}) {
    const keyManager = new KeyManager({ keypairDir, agentName: name });
    await keyManager.load(persist);

    const wallet = new AgentWallet({
      keyManager,
      cluster,
      rpcUrl,
      simulate,
      priorityFees,
    });

    return wallet;
  }

  /**
   * Create a gasless wallet — Kora sponsors all SOL fees.
   * Agent still signs transactions but never needs SOL for gas.
   */
  static async createGasless({
    name = "gasless-agent",
    cluster = process.env.SOLANA_CLUSTER || "devnet",
    rpcUrl = process.env.SOLANA_RPC_URL || null,
    koraUrl = process.env.KORA_URL || "http://localhost:8080",
    keypairDir = process.env.KEYPAIR_DIR || null,
    persist = true,
  } = {}) {
    const keyManager = new KeyManager({ keypairDir, agentName: name });
    await keyManager.load(persist);

    const koraClient = new KoraClient({ baseUrl: koraUrl });

    const wallet = new AgentWallet({
      keyManager,
      cluster,
      rpcUrl,
      simulate: true,
      priorityFees: false, // Kora handles fee payer
      koraClient,
    });

    return wallet;
  }

  /**
   * Create a read-only monitoring wallet (no signing capability).
   * Useful for observer agents that only read chain state.
   */
  static async createReadOnly({
    name = "observer",
    cluster = "devnet",
    rpcUrl = null,
    watchAddress,
  } = {}) {
    // For read-only, we still need a KeyManager but won't sign
    const keyManager = new KeyManager({ agentName: name });
    await keyManager.load(false); // don't persist; we don't need this key

    const wallet = new AgentWallet({
      keyManager,
      cluster,
      rpcUrl,
      simulate: false,
      priorityFees: false,
    });

    wallet._readOnly = true;
    wallet._watchAddress = watchAddress;
    return wallet;
  }
}

module.exports = { WalletFactory };
