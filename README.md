🤖 Solana Agentic Wallet
Built by: Emmanuel  
GitHub: github.com/mani678 
Contact: manichukk@gmail.com


Autonomous AI agent wallets for Solana — fully aligned with the Solana JSON RPC API, Kora paymaster infrastructure, and production security standards.



✅ What's New in v2

| Feature | v1 | v2 |
|---|---|---|
| Transaction simulation (preflight) | ❌ | ✅ `simulateTransaction` before every broadcast |
| Dynamic priority fees | ❌ | ✅ `getRecentPrioritizationFees` 75th percentile |
| WebSocket subscriptions | ❌ | ✅ `accountSubscribe`, `signatureSubscribe` |
| Kora gasless transactions | ❌ | ✅ Full client + `kora.toml` + `signers.toml` |
| KeyManager (safe key layer) | ❌ | ✅ Env → Disk → Generated priority loading |
| Brain/Wallet separation | partial | ✅ Zero cross-imports; fully isolated |
| WalletFactory | ❌ | ✅ Single clean construction entry point |
| File permissions (600) | ❌ | ✅ Owner-only on keypair files |
| LLM adapter stub | ❌ | ✅ Drop-in replace in AgentBrain.decide() |
| Audit log | ❌ | ✅ Every tx logged with timestamp + label |
| Reactive (WS-driven ticks) | ❌ | ✅ Balance change triggers agent tick |



Architecture


┌─────────────────────────────────────────────────────────────┐
│                    AutonomousAgent                          │
│          (orchestrates the sense → decide → act loop)       │
│                                                             │
│   SENSE: reads chain state via AgentWallet                  │
│   DECIDE: calls AgentBrain.decide(state) → Decision         │
│   ACT: translates Decision → AgentWallet calls              │
└───────────────┬───────────────────────────┬─────────────────┘
                │                           │
  ┌─────────────▼──────────┐   ┌────────────▼──────────────┐
  │      AgentBrain        │   │       AgentWallet          │
  │  (strategy/decisions)  │   │   (RPC, signing, fees)     │
  │                        │   │                            │
  │  - rule-based strategy │   │  - simulateTransaction()   │
  │  - LLM/ML plug point   │   │  - getRecentPrioFees()     │
  │  - produces Decision   │   │  - signAndSend()           │
  │  - NO wallet access    │   │  - WS subscriptions        │
  └────────────────────────┘   └─────────────┬──────────────┘
                                             │
                                ┌────────────▼──────────────┐
                                │       KeyManager           │
                                │  (key storage & loading)   │
                                │                            │
                                │  env var → disk → generate │
                                │  file permissions: 600     │
                                │  HSM-ready interface       │
                                └────────────────────────────┘
                                             │
                                ┌────────────▼──────────────┐
                                │      KoraClient (opt.)     │
                                │  (gasless via paymaster)   │
                                └────────────────────────────┘




Quick Start

bash
git clone https://github.com/yourorg/solana-agent-wallet
cd solana-agent-wallet
npm install
cp .env.example .env
node src/cli.js demo


Running Each Feature

Full demo (all features)
bash
node src/cli.js demo


Transaction simulation demo
bash
node src/cli.js wallet:simulate

Shows: valid tx passes simulation, invalid tx caught BEFORE broadcast.

Single agent (with strategy choice)

bash
node src/cli.js agent:run --strategy aggressive --ticks 8
node src/cli.js agent:run --strategy conservative --ticks 8
node src/cli.js agent:run --strategy lp --ticks 8


Reactive agent (WebSocket-driven)
bash
node src/cli.js agent:run --reactive --ticks 6



Multi-agent simulation

bash
node src/cli.js multi-agent


Kora gasless setup

bash
1. Install Kora CLI (requires Rust)
cargo install kora-cli

2. Set fee payer key
export KORA_SIGNER_KEY="<your-base58-devnet-keypair>"

3. Start node
kora --config config/kora.toml rpc start --signers-config config/signers.toml

4. Check health
node src/cli.js kora:health

5. Enable gasless mode
echo "KORA_ENABLED=true" >> .env


Tests

bash
npm test




Security Design

Key management tiers

Tier 1 (devnet/test):  in-memory generated keypair
Tier 2 (staging):      disk file at KEYPAIR_DIR, permissions 600
Tier 3 (production):   environment variable (AGENT_<n>_KEY)
Tier 4 (production+):  HSM/KMS adapter via Kora signers.toml


What the system never does
- Never logs private key bytes anywhere
- Never sends private keys over the network
- Never lets AgentBrain touch AgentWallet directly
- Never broadcasts a transaction that fails simulation

Kora paymaster security model
- Fee payer policy: allow only whitelisted programs (see kora.toml)
- Per-wallet usage limits prevent abuse
- Bearer token auth protects the Kora RPC endpoint
- Redis caching reduces RPC attack surface



Plugging in AI

Replace `AgentBrain.decide()` with any AI system:

js
// Rule-based (current)
const brain = new AgentBrain("aggressive");

// Claude/LLM (see stub in AgentBrain.js)
class ClaudeBrain extends AgentBrain {
  async decide(state) {
    const response = await anthropic.messages.create({
      model: "claude-opus-4-6",
      messages: [{ role: "user", content: `State: ${JSON.stringify(state)}. Decide action as JSON.` }]
    });
    return JSON.parse(response.content[0].text);
  }
}

// Pass to AutonomousAgent — wallet layer unchanged
const agent = new AutonomousAgent({ wallet, brain: new ClaudeBrain(), protocol });


 Project Structure


src/
├── wallet/
│   ├── KeyManager.js        ← key generation, storage, loading
│   ├── AgentWallet.js       ← RPC, signing, simulation, WS subscriptions
│   └── WalletFactory.js     ← clean construction (standard/gasless/readonly)
├── agent/
│   ├── AgentBrain.js        ← decision-making, separated from wallet
│   ├── AutonomousAgent.js   ← sense→decide→act orchestrator
│   └── multiAgent.js        ← 3-agent concurrent simulation
├── dapp/
│   └── MockDeFiProtocol.js  ← test AMM (deposit/withdraw/swap)
├── kora/
│   └── KoraClient.js        ← Kora paymaster JSON-RPC client
└── cli.js                   ← CLI observer
config/
├── kora.toml                ← Kora node configuration
└── signers.toml             ← Kora signer configuration
tests/
└── wallet.test.js
SKILLS.md                    ← machine-readable capability manifest




License

MIT
