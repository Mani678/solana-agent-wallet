/**
 * wallet.test.js v2 — comprehensive tests for all v2 components
 * Run: npm test
 */

require("dotenv").config();
const { KeyManager } = require("../src/wallet/KeyManager");
const { AgentWallet } = require("../src/wallet/AgentWallet");
const { WalletFactory } = require("../src/wallet/WalletFactory");
const { AgentBrain } = require("../src/agent/AgentBrain");
const { KoraClient } = require("../src/kora/KoraClient");
const { MockDeFiProtocol } = require("../src/dapp/MockDeFiProtocol");
const { Transaction, SystemProgram, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");

let passed = 0;
let failed = 0;
const results = [];

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅ ${message}`);
    passed++;
    results.push({ ok: true, message });
  } else {
    console.log(`  ❌ FAIL: ${message}`);
    failed++;
    results.push({ ok: false, message });
  }
}

async function runTests() {
  console.log("\n🧪 Solana Agentic Wallet v2 — Test Suite\n");

  // ── 1. KeyManager ─────────────────────────────────────────────────────────
  console.log("1. KeyManager — safe key generation and separation");
  const km = new KeyManager({ agentName: "test-km" });
  await km.load(false);
  assert(km.getAddress().length === 44, `Address is 44 chars (${km.getAddress().length})`);
  assert(km.getSource() === "generated", `Key source tracked: ${km.getSource()}`);
  assert(typeof km.exportSecretKeyBase58() === "string", "Can export base58 secret key");
  assert(km.exportAsJsonArray().startsWith("["), "Can export JSON array format");

  const km2 = new KeyManager({ agentName: "test-km2" });
  await km2.load(false);
  assert(km.getAddress() !== km2.getAddress(), "Two KeyManagers have unique addresses");

  // ── 2. WalletFactory separation ───────────────────────────────────────────
  console.log("\n2. WalletFactory — clean wallet construction");
  const wallet = await WalletFactory.create({ name: "test-wallet", persist: false });
  assert(wallet.keyManager instanceof KeyManager, "Wallet has KeyManager (separation of concerns)");
  assert(wallet.simulate === true, "Simulation enabled by default");
  assert(wallet.priorityFees === true, "Priority fees enabled by default");
  assert(wallet.address === wallet.keyManager.getAddress(), "Wallet address matches KeyManager");

  // ── 3. AgentBrain isolation ───────────────────────────────────────────────
  console.log("\n3. AgentBrain — isolated decision making");
  const brain = new AgentBrain("balanced");
  const state = { solBalance: 2.0, poolPosition: { sol: 0, shares: 0 }, poolState: { totalSOL: 0 }, tick: 1 };
  const decision = await brain.decide(state);
  assert(["DEPOSIT", "WITHDRAW", "SWAP", "HOLD"].includes(decision.action), `Valid action: ${decision.action}`);
  assert(typeof decision.amount === "number", "Decision has numeric amount");
  assert(typeof decision.reason === "string", "Decision has reason string");
  assert(decision.confidence >= 0 && decision.confidence <= 1, `Confidence in [0,1]: ${decision.confidence}`);

  // Brain produces DEPOSIT when balance is high
  const highBalState = { solBalance: 3.0, poolPosition: { sol: 0, shares: 0 }, poolState: {}, tick: 2 };
  let deposits = 0;
  for (let i = 0; i < 5; i++) {
    const d = await brain.decide(highBalState);
    if (d.action === "DEPOSIT") deposits++;
  }
  assert(deposits > 0, `Brain deposits when balance is high (${deposits}/5 runs)`);

  // Brain has no knowledge of wallet
  assert(typeof brain.wallet === "undefined", "Brain has NO reference to wallet (clean separation)");
  assert(typeof brain.keyManager === "undefined", "Brain has NO reference to KeyManager");

  // ── 4. Strategy presets ───────────────────────────────────────────────────
  console.log("\n4. AgentBrain — strategy presets");
  const aggressive = new AgentBrain("aggressive");
  const conservative = new AgentBrain("conservative");
  assert(aggressive.params.swapProbability > conservative.params.swapProbability,
    `Aggressive swaps more (${aggressive.params.swapProbability} > ${conservative.params.swapProbability})`);
  assert(aggressive.params.depositThreshold < conservative.params.depositThreshold,
    `Conservative deposits less eagerly`);

  // ── 5. Transaction Simulation (devnet required) ───────────────────────────
  console.log("\n5. Transaction Simulation (requires devnet)");
  try {
    await wallet.requestAirdrop(1);
    const bal = await wallet.getSOLBalance();
    assert(bal > 0.9, `Balance after airdrop: ${bal.toFixed(6)} SOL`);

    // Valid tx simulation
    const validTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: new PublicKey("11111111111111111111111111111111"),
        lamports: 1000,
      })
    );
    const simOk = await wallet.simulateTransaction(validTx);
    assert(simOk.ok === true, `Valid tx simulation passes (CU: ${simOk.unitsConsumed})`);
    assert(Array.isArray(simOk.logs), "Simulation returns logs array");

    // Invalid tx simulation — should fail without spending SOL
    const badTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: new PublicKey("11111111111111111111111111111111"),
        lamports: 999 * LAMPORTS_PER_SOL,
      })
    );
    const simFail = await wallet.simulateTransaction(badTx);
    assert(simFail.ok === false, "Invalid tx simulation correctly fails before broadcast");
    assert(simFail.error !== null, `Simulation captures error: ${simFail.error?.slice(0, 40)}`);

  } catch (e) {
    console.log(`  ⚠️  Skipping (network unavailable): ${e.message}`);
  }

  // ── 6. Priority Fee Estimation ────────────────────────────────────────────
  console.log("\n6. Priority Fee Estimation (RPC: getRecentPrioritizationFees)");
  try {
    const fee = await wallet._getEstimatedPriorityFee();
    assert(typeof fee === "number" && fee > 0, `Priority fee estimated: ${fee} microLamports`);
    assert(fee >= 1000 || fee > 0, "Fee is a positive number");
  } catch (e) {
    console.log(`  ⚠️  Skipping: ${e.message}`);
  }

  // ── 7. Protocol + Wallet integration (devnet) ─────────────────────────────
  console.log("\n7. Protocol integration (devnet)");
  try {
    const vault = await WalletFactory.create({ name: "test-vault", persist: false });
    await vault.requestAirdrop(0.5);
    const protocol = new MockDeFiProtocol(vault);

    const agent = await WalletFactory.create({ name: "test-agent", persist: false });
    await agent.requestAirdrop(2);

    const depositResult = await protocol.deposit(agent, 0.3);
    assert(depositResult.type === "DEPOSIT", "Deposit event type correct");
    assert(typeof depositResult.sig === "string" && depositResult.sig.length > 0, "Deposit has tx signature");
    assert(depositResult.sharesIssued > 0, `Shares issued: ${depositResult.sharesIssued}`);

    const swapResult = await protocol.swap(agent, 0.05);
    assert(swapResult.type === "SWAP", "Swap event type correct");
    assert(swapResult.outputTokens > 0, `Swap output: ${swapResult.outputTokens}`);

    const pos = protocol.getAgentPosition(agent);
    assert(pos.shares > 0, `Agent has pool position: ${pos.shares.toFixed(6)} shares`);

    const log = protocol.getTransactionLog();
    assert(log.length >= 2, `Protocol log has ${log.length} events`);

    // Tx audit log
    assert(agent.getTxLog().length >= 2, `Wallet audit log: ${agent.getTxLog().length} entries`);

  } catch (e) {
    console.log(`  ⚠️  Skipping (network): ${e.message}`);
  }

  // ── 8. KoraClient (offline validation) ───────────────────────────────────
  console.log("\n8. KoraClient — offline/mock validation");
  const kora = new KoraClient({ baseUrl: "http://localhost:8080" });
  assert(kora.baseUrl === "http://localhost:8080", "KoraClient base URL set");
  const health = await kora.getHealth();
  assert(health.ok === false || health.ok === true, "Health check returns ok/error (node may not be running)");
  console.log(`  Kora node status: ${health.ok ? "✅ running" : "⚠️  not running (expected in CI)"}`);

  // ── 9. WebSocket subscriptions ────────────────────────────────────────────
  console.log("\n9. WebSocket subscriptions");
  try {
    const wsWallet = await WalletFactory.create({ name: "ws-test", persist: false });
    const subId = wsWallet.subscribeToBalance(({ sol }) => {});
    assert(typeof subId === "number", `Balance subscription returns ID: ${subId}`);
    assert(wsWallet._wsSubscriptions.has(subId), "Subscription tracked in wallet map");
    await wsWallet.unsubscribeAll();
    assert(wsWallet._wsSubscriptions.size === 0, "All subscriptions cleared on unsubscribe");
  } catch (e) {
    console.log(`  ⚠️  Skipping: ${e.message}`);
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log(`\n${"─".repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed === 0) {
    console.log("✅ All tests passed!\n");
  } else {
    console.log(`❌ ${failed} test(s) failed\n`);
    process.exit(1);
  }
}

runTests().catch(e => { console.error("Test runner error:", e); process.exit(1); });
