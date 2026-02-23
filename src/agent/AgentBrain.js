/**
 * AgentBrain — Pure decision-making layer, completely separated from wallet operations.
 *
 * SEPARATION OF RESPONSIBILITIES (enforced by design):
 *
 *   AgentBrain:
 *     ✅ Reads environment state (balances, prices, pool data)
 *     ✅ Applies strategy to produce a structured Decision object
 *     ✅ Knows nothing about keypairs, signing, or RPC
 *     ✅ Pluggable: swap out rule-based logic for ML/LLM/RL
 *
 *   AgentWallet:
 *     ✅ Executes Decisions produced by AgentBrain
 *     ✅ Handles signing, simulation, priority fees, broadcasting
 *     ✅ Knows nothing about trading strategy
 *
 * TO PLUG IN AN LLM:
 *   Replace the decide() method body with an API call to Claude/GPT-4.
 *   The Decision schema stays the same — the wallet layer is unchanged.
 *
 * DECISION SCHEMA:
 *   {
 *     action: "DEPOSIT" | "WITHDRAW" | "SWAP" | "SEND" | "HOLD",
 *     amount: number,        // in SOL or shares depending on action
 *     reason: string,        // human-readable justification (audit trail)
 *     confidence: number,    // 0-1 (for RL/ML strategies)
 *     metadata: object       // strategy-specific extra data
 *   }
 */

class AgentBrain {
  /**
   * @param {string} strategy  - "conservative" | "aggressive" | "lp" | "custom"
   * @param {object} params    - Strategy-specific parameters
   */
  constructor(strategy = "balanced", params = {}) {
    this.strategy = strategy;
    this.params = {
      // How much SOL to keep idle before depositing
      depositThreshold: 1.5,
      // Minimum balance to always keep (safety buffer)
      safetyBuffer: 0.1,
      // Probability of swapping per tick (0-1)
      swapProbability: 0.3,
      // SOL amount per swap
      swapAmount: 0.05,
      // Withdraw this fraction of shares when taking profit
      withdrawFraction: 0.5,
      // Probability to withdraw per tick when in profit
      withdrawProbability: 0.15,
      ...params,
    };

    // Strategy presets
    const presets = {
      aggressive:   { depositThreshold: 1.1, swapProbability: 0.6, swapAmount: 0.12 },
      conservative: { depositThreshold: 2.0, swapProbability: 0.1, swapAmount: 0.02 },
      lp:           { depositThreshold: 1.0, swapProbability: 0.05, swapAmount: 0.01 },
      balanced:     {},
    };

    if (presets[strategy]) {
      this.params = { ...this.params, ...presets[strategy] };
    }

    // Decision history for analysis
    this._history = [];
  }

  // ─── Core Decision Method ──────────────────────────────────────────────────

  /**
   * Produce a Decision given current environment state.
   *
   * This is the only method callers use. Everything strategy-specific
   * lives inside here — making it easy to replace with LLM/ML/RL.
   *
   * @param {EnvironmentState} state - Current world state
   * @returns {Decision}
   */
  async decide(state) {
    const {
      solBalance,
      poolPosition,    // { sol, shares }
      poolState,       // { totalSOL, totalShares }
      tick,
    } = state;

    let decision;

    // ── Rule-based strategy (replace this block with LLM/RL) ──────────────

    const availableSOL = solBalance - this.params.safetyBuffer;
    const hasPosition = poolPosition && poolPosition.shares > 0.001;

    if (availableSOL > this.params.depositThreshold) {
      // Excess idle SOL — put it to work
      const depositAmount = parseFloat(
        (availableSOL - this.params.depositThreshold * 0.8).toFixed(6)
      );
      decision = {
        action: "DEPOSIT",
        amount: depositAmount,
        reason: `Idle SOL (${solBalance.toFixed(4)}) exceeds threshold (${this.params.depositThreshold})`,
        confidence: 0.85,
        metadata: { trigger: "threshold" },
      };

    } else if (hasPosition && Math.random() < this.params.withdrawProbability) {
      // Take partial profit
      const shares = parseFloat(
        (poolPosition.shares * this.params.withdrawFraction).toFixed(6)
      );
      decision = {
        action: "WITHDRAW",
        amount: shares,
        reason: `Taking ${(this.params.withdrawFraction * 100).toFixed(0)}% profit — ${poolPosition.shares.toFixed(4)} shares held`,
        confidence: 0.7,
        metadata: { sharesHeld: poolPosition.shares },
      };

    } else if (availableSOL > this.params.swapAmount + 0.05 &&
               Math.random() < this.params.swapProbability) {
      // Execute a swap
      const swapAmt = Math.min(
        this.params.swapAmount,
        availableSOL - this.params.safetyBuffer
      );
      decision = {
        action: "SWAP",
        amount: parseFloat(swapAmt.toFixed(6)),
        reason: `Market signal — swapping ${swapAmt.toFixed(4)} SOL`,
        confidence: 0.6,
        metadata: { strategy: this.strategy, poolSOL: poolState?.totalSOL },
      };

    } else {
      // Hold — no favourable conditions
      decision = {
        action: "HOLD",
        amount: 0,
        reason: `No action — bal: ${solBalance.toFixed(4)} SOL, pos: ${poolPosition?.shares?.toFixed(4) ?? 0} shares`,
        confidence: 0.9,
        metadata: {},
      };
    }

    // ── End of strategy block ─────────────────────────────────────────────

    // Record for audit/analysis
    this._history.push({ tick, state: { solBalance, shares: poolPosition?.shares }, decision });
    return decision;
  }

  // ─── LLM Adapter Stub ─────────────────────────────────────────────────────

  /**
   * Example: replace decide() with this for Claude-powered decisions.
   * Uncomment and add ANTHROPIC_API_KEY to .env to use.
   *
   * async decide(state) {
   *   const Anthropic = require("@anthropic-ai/sdk");
   *   const client = new Anthropic();
   *   const prompt = `
   *     You are a DeFi trading agent on Solana. Given this state:
   *     ${JSON.stringify(state, null, 2)}
   *
   *     Decide ONE action: DEPOSIT, WITHDRAW, SWAP, or HOLD.
   *     Respond with ONLY valid JSON matching this schema:
   *     { "action": string, "amount": number, "reason": string, "confidence": number }
   *   `;
   *   const msg = await client.messages.create({
   *     model: "claude-opus-4-6",
   *     max_tokens: 256,
   *     messages: [{ role: "user", content: prompt }]
   *   });
   *   return JSON.parse(msg.content[0].text);
   * }
   */

  // ─── Analytics ────────────────────────────────────────────────────────────

  getDecisionHistory() { return [...this._history]; }

  getActionSummary() {
    const counts = {};
    for (const { decision } of this._history) {
      counts[decision.action] = (counts[decision.action] || 0) + 1;
    }
    return counts;
  }

  getAverageConfidence() {
    if (!this._history.length) return 0;
    const sum = this._history.reduce((a, { decision }) => a + decision.confidence, 0);
    return (sum / this._history.length).toFixed(3);
  }
}

module.exports = { AgentBrain };
