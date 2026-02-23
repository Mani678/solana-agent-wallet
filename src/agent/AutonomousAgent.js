/**
 * AutonomousAgent — orchestrates AgentBrain + AgentWallet + Protocol.
 *
 * RESPONSIBILITIES (clear separation):
 *
 *   AutonomousAgent:
 *     ✅ Runs the sense → decide → act loop
 *     ✅ Collects environment state for the Brain
 *     ✅ Translates Brain decisions into Wallet calls
 *     ✅ Manages WebSocket subscriptions for reactive behaviour
 *     ✅ Handles errors, retries, and graceful shutdown
 *
 *   AgentBrain:     produces decisions (what to do)
 *   AgentWallet:    executes transactions (how to do it)
 *   MockDeFiProtocol: the environment the agent operates in
 */

const { AgentBrain } = require("./AgentBrain");

class AutonomousAgent {
  /**
   * @param {object} opts
   * @param {string}          opts.name
   * @param {AgentWallet}     opts.wallet       - Injected wallet (from WalletFactory)
   * @param {AgentBrain}      opts.brain        - Injected decision layer
   * @param {MockDeFiProtocol} opts.protocol    - Protocol to interact with
   * @param {object}          [opts.config]
   * @param {number}          [opts.config.tickMs]    - Loop interval ms
   * @param {number}          [opts.config.maxTicks]  - 0 = run forever
   * @param {boolean}         [opts.config.reactive]  - Enable WebSocket-driven ticks
   */
  constructor({ name, wallet, brain, protocol, config = {} }) {
    this.name = name;
    this.wallet = wallet;
    this.brain = brain;
    this.protocol = protocol;

    this.config = {
      tickMs: parseInt(process.env.AGENT_TICK_MS || "4000"),
      maxTicks: parseInt(process.env.AGENT_MAX_TICKS || "10"),
      reactive: false,
      ...config,
    };

    this.tick = 0;
    this.running = false;
    this._wsSubId = null;
    this._executionLog = [];
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  async start() {
    this.running = true;
    console.log(`\n[${this.name}] ▶ Starting — wallet: ${this.wallet.address}`);
    console.log(`[${this.name}] Strategy: ${this.brain.strategy} | ticks: ${this.config.maxTicks} | tickMs: ${this.config.tickMs}ms`);

    // Optional: subscribe to real-time balance changes (reactive mode)
    if (this.config.reactive) {
      this._wsSubId = this.wallet.subscribeToBalance(({ sol }) => {
        console.log(`[${this.name}] 🔔 Reactive trigger — balance changed to ${sol.toFixed(6)} SOL`);
        // In reactive mode, trigger an extra decision cycle on balance change
        if (this.running) this._tickOnce().catch(() => {});
      });
    }

    // Main decision loop
    while (this.running) {
      this.tick++;
      await this._tickOnce();

      if (this.config.maxTicks > 0 && this.tick >= this.config.maxTicks) {
        this.running = false;
        break;
      }

      await this._sleep(this.config.tickMs);
    }

    await this._shutdown();
    return this._executionLog;
  }

  stop() {
    this.running = false;
    console.log(`[${this.name}] ■ Stop requested`);
  }

  // ─── Single Tick ───────────────────────────────────────────────────────────

  async _tickOnce() {
    const tickStart = Date.now();
    const logEntry = { tick: this.tick, ts: new Date().toISOString() };

    try {
      // ── SENSE: collect environment state ─────────────────────────────────
      const state = await this._sense();
      logEntry.state = { solBalance: state.solBalance, shares: state.poolPosition?.shares };

      // ── DECIDE: ask Brain for a decision ─────────────────────────────────
      const decision = await this.brain.decide(state);
      logEntry.decision = decision;

      console.log(
        `[${this.name}] Tick ${this.tick}: ${decision.action.padEnd(8)} ` +
        `amt=${decision.amount.toFixed(4)} conf=${decision.confidence} ` +
        `bal=${state.solBalance.toFixed(4)} SOL`
      );
      if (process.env.LOG_LEVEL === "debug") {
        console.log(`[${this.name}]   reason: ${decision.reason}`);
      }

      // ── ACT: execute the decision via wallet ──────────────────────────────
      const result = await this._act(decision, state);
      logEntry.result = result;
      logEntry.durationMs = Date.now() - tickStart;

    } catch (err) {
      logEntry.error = err.message;
      console.error(`[${this.name}] Tick ${this.tick} ERROR: ${err.message}`);
    }

    this._executionLog.push(logEntry);
  }

  // ─── Sense ─────────────────────────────────────────────────────────────────

  async _sense() {
    const [solBalance, poolPosition, poolState] = await Promise.all([
      this.wallet.getSOLBalance(),
      Promise.resolve(this.protocol.getAgentPosition(this.wallet)),
      Promise.resolve(this.protocol.getPoolState()),
    ]);

    return { solBalance, poolPosition, poolState, tick: this.tick };
  }

  // ─── Act ───────────────────────────────────────────────────────────────────

  /**
   * Translate a Brain Decision into a Wallet + Protocol action.
   * This is the ONLY place where Brain decisions touch wallet code.
   */
  async _act(decision, state) {
    switch (decision.action) {
      case "DEPOSIT": {
        if (decision.amount < 0.001) return { status: "skipped", reason: "amount too small" };
        const result = await this.protocol.deposit(this.wallet, decision.amount);
        return { status: "executed", type: "DEPOSIT", sig: result.sig };
      }

      case "WITHDRAW": {
        if (decision.amount < 0.001) return { status: "skipped", reason: "shares too small" };
        const result = await this.protocol.withdraw(this.wallet, decision.amount);
        return { status: "executed", type: "WITHDRAW", sig: result.sig };
      }

      case "SWAP": {
        if (decision.amount < 0.001) return { status: "skipped", reason: "amount too small" };
        const result = await this.protocol.swap(this.wallet, decision.amount);
        return { status: "executed", type: "SWAP", sig: result.feeSig };
      }

      case "HOLD":
        return { status: "hold" };

      default:
        return { status: "unknown_action", action: decision.action };
    }
  }

  // ─── Shutdown ──────────────────────────────────────────────────────────────

  async _shutdown() {
    // Clean up WebSocket subscriptions
    if (this._wsSubId !== null) {
      try {
        await this.wallet.connection.removeAccountChangeListener(this._wsSubId);
      } catch { /* ignore */ }
    }
    await this.wallet.unsubscribeAll();

    const finalBalance = await this.wallet.getSOLBalance().catch(() => "n/a");
    console.log(`[${this.name}] ■ Stopped. Final balance: ${typeof finalBalance === "number" ? finalBalance.toFixed(6) : finalBalance} SOL`);
  }

  // ─── Summary ───────────────────────────────────────────────────────────────

  getSummary() {
    return {
      name: this.name,
      address: this.wallet.address,
      strategy: this.brain.strategy,
      totalTicks: this.tick,
      actionSummary: this.brain.getActionSummary(),
      avgConfidence: this.brain.getAverageConfidence(),
      txLog: this.wallet.getTxLog(),
      executionLog: this._executionLog,
    };
  }

  _sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
}

module.exports = { AutonomousAgent };
