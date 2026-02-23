/**
 * MockDeFiProtocol v2 — test AMM with real devnet transactions.
 *
 * All fee transfers are REAL confirmed on-chain transactions.
 * Pool share accounting is in-memory (simulating on-chain PDA state).
 *
 * To upgrade to a real protocol (Raydium, Orca, Jupiter):
 *   Replace the deposit/withdraw/swap method bodies with SDK calls.
 *   The AgentWallet.signAndSend() handles any Transaction object.
 */

const { PublicKey, Transaction, SystemProgram, LAMPORTS_PER_SOL } = require("@solana/web3.js");

class MockDeFiProtocol {
  constructor(vaultWallet) {
    this.vault = vaultWallet;
    this.pool = { totalSOL: 0, positions: {}, totalShares: 0 };
    this.feeRate = 0.003;
    this.txLog = [];
  }

  // ─── Deposit ──────────────────────────────────────────────────────────────

  async deposit(agentWallet, amountSOL) {
    if (amountSOL <= 0) throw new Error("Deposit must be positive");

    const balance = await agentWallet.getSOLBalance();
    const needed = amountSOL + 0.002; // fee buffer
    if (balance < needed) throw new Error(`Insufficient: have ${balance.toFixed(6)}, need ${needed.toFixed(6)}`);

    // Real on-chain transfer — uses simulation + priority fees from AgentWallet
    const sig = await agentWallet.sendSOL(this.vault.address, amountSOL);

    const sharesIssued = this.pool.totalShares === 0
      ? amountSOL
      : (amountSOL / this.pool.totalSOL) * this.pool.totalShares;

    const addr = agentWallet.address;
    if (!this.pool.positions[addr]) this.pool.positions[addr] = { sol: 0, shares: 0 };
    this.pool.positions[addr].sol += amountSOL;
    this.pool.positions[addr].shares += sharesIssued;
    this.pool.totalSOL += amountSOL;
    this.pool.totalShares += sharesIssued;

    const event = {
      type: "DEPOSIT", agent: agentWallet.name,
      address: addr, amountSOL, sharesIssued: +sharesIssued.toFixed(6),
      sig, ts: new Date().toISOString(),
    };
    this.txLog.push(event);
    console.log(`[Protocol] DEPOSIT ${amountSOL} SOL from ${agentWallet.name} | shares: ${sharesIssued.toFixed(4)}`);
    return event;
  }

  // ─── Withdraw ─────────────────────────────────────────────────────────────

  async withdraw(agentWallet, sharesToRedeem) {
    const addr = agentWallet.address;
    const pos = this.pool.positions[addr];
    if (!pos || pos.shares < sharesToRedeem) {
      throw new Error(`Insufficient shares. Have: ${pos?.shares?.toFixed(6) ?? 0}, need: ${sharesToRedeem}`);
    }

    const solAmount = (sharesToRedeem / this.pool.totalShares) * this.pool.totalSOL;
    const fee = solAmount * this.feeRate;
    const netSOL = parseFloat((solAmount - fee).toFixed(9));

    // Vault returns SOL to agent
    const sig = await this.vault.sendSOL(agentWallet.address, netSOL);

    pos.shares -= sharesToRedeem;
    pos.sol -= solAmount;
    this.pool.totalSOL -= netSOL;
    this.pool.totalShares -= sharesToRedeem;

    const event = {
      type: "WITHDRAW", agent: agentWallet.name, address: addr,
      sharesToRedeem, netSOL: +netSOL.toFixed(9), fee: +fee.toFixed(9), sig,
      ts: new Date().toISOString(),
    };
    this.txLog.push(event);
    console.log(`[Protocol] WITHDRAW ${netSOL.toFixed(6)} SOL to ${agentWallet.name}`);
    return event;
  }

  // ─── Swap ─────────────────────────────────────────────────────────────────

  async swap(agentWallet, inputSOL) {
    const balance = await agentWallet.getSOLBalance();
    if (balance < inputSOL + 0.002) throw new Error(`Insufficient balance for swap`);

    const poolSOL = this.pool.totalSOL || 1;
    const outputTokens = (inputSOL * 1000) / (poolSOL + inputSOL);
    const priceImpact = (inputSOL / poolSOL) * 100;
    const fee = inputSOL * this.feeRate;

    // Fee transfer is a real on-chain tx
    const feeSig = await agentWallet.sendSOL(this.vault.address, fee);
    this.pool.totalSOL += fee;

    const event = {
      type: "SWAP", agent: agentWallet.name, address: agentWallet.address,
      inputSOL, outputTokens: +outputTokens.toFixed(6),
      priceImpact: +priceImpact.toFixed(4), fee: +fee.toFixed(9),
      feeSig, ts: new Date().toISOString(),
    };
    this.txLog.push(event);
    console.log(`[Protocol] SWAP ${inputSOL} SOL → ${outputTokens.toFixed(4)} TOKEN | impact: ${priceImpact.toFixed(2)}%`);
    return event;
  }

  // ─── State Reads ──────────────────────────────────────────────────────────

  getPoolState() {
    return {
      totalSOL: +this.pool.totalSOL.toFixed(9),
      totalShares: +this.pool.totalShares.toFixed(6),
      positions: Object.entries(this.pool.positions).map(([addr, pos]) => ({
        address: addr.slice(0, 10) + "...",
        sol: +pos.sol.toFixed(6),
        shares: +pos.shares.toFixed(6),
      })),
    };
  }

  getAgentPosition(agentWallet) {
    return this.pool.positions[agentWallet.address] || { sol: 0, shares: 0 };
  }

  getTransactionLog() { return [...this.txLog]; }
}

module.exports = { MockDeFiProtocol };
