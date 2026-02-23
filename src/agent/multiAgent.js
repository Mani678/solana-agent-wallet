/**
 * MultiAgentSimulation v2 — uses saved keypairs, no auto-airdrop
 */

require("dotenv").config();
const { WalletFactory } = require("../wallet/WalletFactory");
const { AgentBrain } = require("./AgentBrain");
const { AutonomousAgent } = require("./AutonomousAgent");
const { MockDeFiProtocol } = require("../dapp/MockDeFiProtocol");

const AGENT_CONFIGS = [
  {
    name: "mywallet",
    strategy: "aggressive",
    brainParams: { depositThreshold: 1.1, swapProbability: 0.65, swapAmount: 0.08 },
    agentConfig: { tickMs: 5000, maxTicks: 5 },
  },
  {
    name: "alpha",
    strategy: "conservative",
    brainParams: { depositThreshold: 1.8, swapProbability: 0.1, swapAmount: 0.02 },
    agentConfig: { tickMs: 5000, maxTicks: 5 },
  },
  {
    name: "beta",
    strategy: "lp",
    brainParams: { depositThreshold: 0.8, swapProbability: 0.05, swapAmount: 0.01 },
    agentConfig: { tickMs: 5000, maxTicks: 5 },
  },
];

async function runMultiAgentSimulation() {
  let chalk;
  try { chalk = require("chalk"); } catch { chalk = { cyan: s=>s, green: s=>s, yellow: s=>s, red: s=>s }; }

  console.log(chalk.cyan.bold("\n🌐 Multi-Agent Solana Wallet Simulation\n"));
  console.log("Loading saved wallets from keys/ folder — no airdrop\n");

  // Load vault wallet
  const vaultWallet = await WalletFactory.create({ name: "vault", persist: true });
  const vaultBal = await vaultWallet.getSOLBalance();
  console.log(chalk.yellow(`Protocol Vault: ${vaultWallet.address} | ${vaultBal.toFixed(6)} SOL`));

  if (vaultBal < 0.05) {
    console.log(chalk.red(`\n❌ Vault balance too low. Fund at https://faucet.solana.com → ${vaultWallet.address}\n`));
    return;
  }

  const protocol = new MockDeFiProtocol(vaultWallet);

  // Load all agents from saved keypairs
  const agents = [];
  for (const cfg of AGENT_CONFIGS) {
    const wallet = await WalletFactory.create({ name: cfg.name, persist: true });
    const bal = await wallet.getSOLBalance();
    console.log(chalk.green(`✅ ${cfg.name} — ${wallet.address} | ${bal.toFixed(6)} SOL | strategy: ${cfg.strategy}`));

    if (bal < 0.1) {
      console.log(chalk.red(`   ❌ Balance too low — fund at https://faucet.solana.com → ${wallet.address}`));
      return;
    }

    const brain = new AgentBrain(cfg.strategy, cfg.brainParams);
    const agent = new AutonomousAgent({
      name: cfg.name,
      wallet,
      brain,
      protocol,
      config: cfg.agentConfig,
    });

    agents.push(agent);
  }

  console.log(chalk.cyan("\n▶ All agents loaded — starting concurrent execution\n") + "─".repeat(60));

  // Run all agents concurrently
  const results = await Promise.allSettled(agents.map(a => a.start()));

  // Final report
  console.log("\n" + "═".repeat(60));
  console.log(chalk.cyan.bold("📊 SIMULATION RESULTS"));
  console.log("═".repeat(60));

  for (let i = 0; i < agents.length; i++) {
    const agent = agents[i];
    const summary = agent.getSummary();
    const result = results[i];
    const finalBalance = await agent.wallet.getSOLBalance().catch(() => null);
    const pos = protocol.getAgentPosition(agent.wallet);

    console.log(`\n${chalk.yellow(summary.name)} [${summary.strategy}]`);
    console.log(`  Address     : ${summary.address?.slice(0, 24)}...`);
    console.log(`  Final SOL   : ${finalBalance?.toFixed(6) ?? "n/a"}`);
    console.log(`  Pool Shares : ${(pos.shares || 0).toFixed(6)}`);
    console.log(`  Actions     : ${JSON.stringify(summary.actionSummary)}`);
    console.log(`  Confidence  : ${summary.avgConfidence}`);
    console.log(`  On-chain Tx : ${summary.txLog.length}`);
    console.log(`  Status      : ${result.status === "fulfilled" ? chalk.green("✅ OK") : chalk.red("❌ ERROR")}`);
  }

  const pool = protocol.getPoolState();
  const txLog = protocol.getTransactionLog();

  console.log(`\n${chalk.cyan.bold("🏊 Final Pool State")}`);
  console.log(`  Total SOL    : ${pool.totalSOL}`);
  console.log(`  Total Shares : ${pool.totalShares}`);
  console.log(`  Participants : ${pool.positions.length}`);

  console.log(`\n${chalk.cyan.bold(`📜 All Transactions (${txLog.length} total)`)}`);
  const icons = { DEPOSIT: "💰", WITHDRAW: "💸", SWAP: "🔄" };
  txLog.forEach(tx => {
    const icon = icons[tx.type] || "•";
    console.log(`  ${icon} [${tx.ts.slice(11,19)}] ${(tx.agent||"").padEnd(12)} ${tx.type.padEnd(8)} ${tx.amountSOL || tx.inputSOL || tx.sharesToRedeem || ""}`);
  });

  console.log("\n" + "═".repeat(60) + "\n");
}

if (require.main === module) {
  runMultiAgentSimulation().catch(console.error);
}

module.exports = { runMultiAgentSimulation };
