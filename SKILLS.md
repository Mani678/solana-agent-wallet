SKILLS.md v2 — Agent Capability & Interface Contract

> Machine-readable manifest for AI agents, orchestrators, and automated tooling.
> This file describes every capability, interface, security guarantee, and
> extension point in the solana-agent-wallet system.
>
> References:
>   - https://launch.solana.com/docs/kora/operators
>   - https://solana.com/docs/rpc
>   - https://solana.com/wallets



System Identity

| Property | Value |
|---|---|
| Package | solana-agent-wallet v2 |
| Author  | Irechukwu Emmanuel Chimereze         |
| Language | Node.js ≥ 18 |
| Network | Solana Devnet (default) |
| Signing | Ed25519 via @solana/web3.js |
| Gasless | Kora paymaster (optional) |
| Key Storage | Env var → Disk → Generated (priority order) |

---

## Architecture: Separation of Responsibilities

```
KeyManager      → key generation, loading, storage (env/disk/HSM)
AgentWallet     → RPC calls, tx building, signing, broadcasting
AgentBrain      → strategy decisions (knows nothing about wallets)
AutonomousAgent → orchestrates Brain + Wallet + Protocol loop
WalletFactory   → clean construction entry point
KoraClient      → gasless tx via Kora paymaster
MockDeFiProtocol→ test AMM (deposit/withdraw/swap)
```

**AgentBrain has ZERO dependency on AgentWallet. Wallet has ZERO dependency on strategy.**

---

## Capability 1: Key Management (KeyManager)

```js
const { KeyManager } = require("./src/wallet/KeyManager");
const km = new KeyManager({ agentName: "bot-1", keypairDir: "./keys" });
await km.load(persist=true);

km.getAddress()           // base58 public key (safe to log)
km.getPublicKey()         // PublicKey object
km.getSource()            // "env" | "disk" | "generated"
km.exportSecretKeyBase58() // ⚠️ backup only — never log
km.exportAsJsonArray()     // ⚠️ Solana CLI format — backup only
```

**Key loading priority:**
1. `AGENT_<NAME>_KEY` environment variable (base58 or JSON array)
2. `<keypairDir>/<name>.json` disk file (permissions: 600)
3. Fresh generated keypair (optionally persisted)

---

## Capability 2: Wallet Operations (AgentWallet)

```js
const { WalletFactory } = require("./src/wallet/WalletFactory");

// Standard wallet (agent pays own SOL fees)
const wallet = await WalletFactory.create({ name: "my-bot" });

// Gasless wallet (Kora sponsors SOL fees)
const wallet = await WalletFactory.createGasless({ name: "my-bot" });

// Read-only observer
const wallet = await WalletFactory.createReadOnly({ name: "observer" });
```

### RPC Methods Used

| Method | SDK Call | Purpose |
|---|---|---|
| getBalance | `connection.getBalance()` | SOL balance |
| getTokenAccountsByOwner | `connection.getTokenAccountsByOwner()` | SPL balance |
| getLatestBlockhash | `connection.getLatestBlockhash()` | Tx blockhash |
| simulateTransaction | `connection.simulateTransaction()` | Preflight check |
| getRecentPrioritizationFees | `connection.getRecentPrioritizationFees()` | Dynamic fee |
| sendTransaction | via `sendAndConfirmTransaction()` | Broadcast |
| getSignaturesForAddress | `connection.getSignaturesForAddress()` | History |
| requestAirdrop | `connection.requestAirdrop()` | Devnet funding |
| accountSubscribe (WS) | `connection.onAccountChange()` | Real-time events |
| signatureSubscribe (WS) | `connection.onSignature()` | Confirmation events |

### Wallet Interface

```js
// Balances
await wallet.getSOLBalance()           // → number (SOL)
await wallet.getSPLBalance(mintAddr)   // → number (token units)

// Transaction simulation (runs BEFORE every broadcast)
const { ok, logs, error, unitsConsumed } = await wallet.simulateTransaction(tx);

// Priority fee estimation (75th percentile of recent fees)
const microLamports = await wallet._getEstimatedPriorityFee();

// Autonomous signing + broadcast (simulation + priority fees included)
const sig = await wallet.signAndSend(transaction, { label: "my-tx" });

// Gasless via Kora (Kora sponsors the SOL fee)
const sig = await wallet.signAndSendGasless(transaction);

// Offline signing (no broadcast — for multisig flows)
const signedTx = wallet.signOffline(transaction);

// Transfers
const sig = await wallet.sendSOL(toAddress, amountSOL);
const sig = await wallet.sendSPL(mintAddress, toAddress, amount);

// WebSocket subscriptions
const subId = wallet.subscribeToBalance(({ sol, lamports }) => { ... });
const subId = wallet.subscribeToAccount(address, callback);
const subId = wallet.subscribeToSignature(sig, ({ ok, err }) => { ... });
await wallet.unsubscribeAll();

// Audit
wallet.getTxLog()    // all confirmed transactions by this wallet
wallet.clearTxLog()
```

---

## Capability 3: Decision Making (AgentBrain)

```js
const { AgentBrain } = require("./src/agent/AgentBrain");
const brain = new AgentBrain("balanced", { depositThreshold: 1.5, swapProbability: 0.3 });

const decision = await brain.decide({
  solBalance: 1.8,
  poolPosition: { sol: 0.5, shares: 0.5 },
  poolState: { totalSOL: 2.0, totalShares: 2.0 },
  tick: 5,
});
// → { action, amount, reason, confidence, metadata }
```

### Decision Schema

```json
{
  "action": "DEPOSIT | WITHDRAW | SWAP | HOLD",
  "amount": 0.1,
  "reason": "human-readable explanation for audit",
  "confidence": 0.85,
  "metadata": { "strategy": "balanced", "trigger": "threshold" }
}
```

### Strategy Presets

| Strategy | depositThreshold | swapProbability | swapAmount |
|---|---|---|---|
| aggressive | 1.1 | 0.65 | 0.12 |
| balanced | 1.5 | 0.3 | 0.05 |
| conservative | 2.0 | 0.1 | 0.02 |
| lp | 1.0 | 0.05 | 0.01 |

### Plugging in an LLM / ML Model

Replace only the `decide()` method body. The Decision schema stays the same.
The wallet layer is completely unchanged. See `AgentBrain.js` for the stub.

---

## Capability 4: Gasless Transactions (KoraClient)

```js
const { KoraClient } = require("./src/kora/KoraClient");
const kora = new KoraClient({ baseUrl: "http://localhost:8080" });

await kora.getHealth()                      // node health check
await kora.getSupportedTokens()             // accepted payment tokens
await kora.estimateFee(serializedTx, mint)  // fee in SPL tokens
await kora.signAndSend(serializedTx)        // co-sign and broadcast
await kora.sponsorAndSend(tx, keypair)      // high-level helper
```

**Kora setup:**
```bash
cargo install kora-cli
kora --config config/kora.toml rpc start --signers-config config/signers.toml
```

---

## Capability 5: Autonomous Agent Loop (AutonomousAgent)

```js
const { AutonomousAgent } = require("./src/agent/AutonomousAgent");
const agent = new AutonomousAgent({ name, wallet, brain, protocol, config });

await agent.start()   // runs until maxTicks or stop()
agent.stop()          // graceful shutdown
agent.getSummary()    // { name, address, strategy, actionSummary, avgConfidence, txLog }
```

**Loop:**
```
SENSE  → getSOLBalance() + getAgentPosition() + getPoolState()
DECIDE → brain.decide(state)   [Brain has no wallet access]
ACT    → wallet.signAndSend()  [Wallet has no strategy knowledge]
WAIT   → tickMs
REPEAT
```

---

## Security Contract

| Property | Implementation |
|---|---|
| Key never in logs | KeyManager._log() never references secretKey bytes |
| Key isolation | Each agent has independent KeyManager; keys never cross agents |
| Signing is local | All Ed25519 signing in-process; no key sent over network |
| Pre-broadcast simulation | Every tx simulated before signing by default |
| Priority fees | Dynamic 75th-percentile fee prevents tx drops |
| WebSocket cleanup | unsubscribeAll() called on shutdown |
| Brain/Wallet separation | Zero import between AgentBrain and AgentWallet |
| Audit trail | Every confirmed tx logged in wallet.getTxLog() |

**Production upgrades:**
- Replace KeyManager in-memory keypair with HSM adapter
- Add spending policy engine to AutonomousAgent._act()
- Enable Redis caching in kora.toml for high throughput
- Use Prometheus /metrics endpoint (kora.toml: metrics.enabled=true)

---

## Environment Variables

```env
SOLANA_CLUSTER=devnet
SOLANA_RPC_URL=               # optional private RPC
KEYPAIR_DIR=./keys            # where to persist agent keypairs
KORA_URL=http://localhost:8080
KORA_ENABLED=false
AGENT_<NAME>_KEY=             # base58 or JSON array secret key
AGENT_TICK_MS=4000
AGENT_MAX_TICKS=10
LOG_LEVEL=info                # info | debug | silent
```

---

## Error Handling

```js
try {
  const sig = await wallet.signAndSend(tx);
} catch (e) {
  if (e.message.includes("simulation failed")) { /* tx would fail — don't retry */ }
  if (e.message.includes("Insufficient"))      { /* low balance — top up */ }
  if (e.message.includes("blockhash"))         { /* retry with fresh blockhash */ }
}
```

---

## CLI Commands

```bash
node src/cli.js demo                                      # full walkthrough
node src/cli.js wallet:create --name alice               # create + fund wallet
node src/cli.js wallet:balance <address>                 # check balance
node src/cli.js wallet:simulate                          # demo preflight simulation
node src/cli.js agent:run --strategy aggressive --ticks 8 # single agent
node src/cli.js multi-agent                              # 3-agent simulation
node src/cli.js kora:health                              # check Kora node
npm test                                                 # run test suite
```
