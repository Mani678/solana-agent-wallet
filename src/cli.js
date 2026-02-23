#!/usr/bin/env node
require("dotenv").config();

const { program } = require("commander");
const { WalletFactory } = require("./wallet/WalletFactory");
const { AgentBrain } = require("./agent/AgentBrain");
const { AutonomousAgent } = require("./agent/AutonomousAgent");
const { MockDeFiProtocol } = require("./dapp/MockDeFiProtocol");
const { KoraClient } = require("./kora/KoraClient");

let chalk;
try { chalk = require("chalk"); } catch { chalk = { cyan: s=>s, green: s=>s, yellow: s=>s, red: s=>s }; }

program.name("agent-wallet").description("Solana Agentic Wallet v2").version("2.0.0");

// wallet:create
program
  .command("wallet:create")
  .option("-n, --name <n>", "Wallet name", "my-agent")
  .option("--airdrop <sol>", "SOL to airdrop (default: 0 = skip)", "0")
  .action(async (opts) => {
    const wallet = await WalletFactory.create({ name: opts.name, persist: true });
    console.log(chalk.green("\n✅ Wallet Created"));
    console.log(`  Name    : ${wallet.name}`);
    console.log(`  Address : ${wallet.address}`);
    console.log(`  Saved to: keys/${opts.name}.json`);
    const amt = parseFloat(opts.airdrop);
    if (amt > 0) {
      try {
        await wallet.requestAirdrop(amt);
        console.log(`  Balance : ${await wallet.getSOLBalance()} SOL`);
      } catch(e) {
        console.log(chalk.yellow(`  Airdrop failed — fund manually at https://faucet.solana.com`));
        console.log(`  Address: ${wallet.address}`);
      }
    } else {
      console.log(chalk.yellow(`\n  Fund this address at https://faucet.solana.com:`));
      console.log(`  ${wallet.address}\n`);
    }
  });

// wallet:balance
program
  .command("wallet:balance <address>")
  .action(async (address) => {
    const { Connection, PublicKey, LAMPORTS_PER_SOL, clusterApiUrl } = require("@solana/web3.js");
    const conn = new Connection(clusterApiUrl("devnet"), "confirmed");
    const lamports = await conn.getBalance(new PublicKey(address));
    console.log(`\n  ${address}`);
    console.log(`  Balance: ${chalk.yellow((lamports/LAMPORTS_PER_SOL).toFixed(6))} SOL\n`);
  });

// agent:run — uses saved keypairs, NO auto-airdrop
program
  .command("agent:run")
  .option("-n, --name <n>", "Agent wallet name (must exist in keys/)", "mywallet")
  .option("-v, --vault <v>", "Vault wallet name (must exist in keys/)", "vault")
  .option("-s, --strategy <s>", "aggressive|conservative|lp|balanced", "balanced")
  .option("-t, --ticks <n>", "Number of ticks", "5")
  .option("--tick-ms <ms>", "Tick interval ms", "4000")
  .action(async (opts) => {
    console.log(chalk.cyan(`\n🤖 Loading wallets — no airdrop\n`));

    const agentWallet = await WalletFactory.create({ name: opts.name, persist: true });
    const vaultWallet = await WalletFactory.create({ name: opts.vault, persist: true });

    const agentBal = await agentWallet.getSOLBalance();
    const vaultBal = await vaultWallet.getSOLBalance();

    console.log(`  Agent : ${agentWallet.address} | ${agentBal.toFixed(6)} SOL`);
    console.log(`  Vault : ${vaultWallet.address} | ${vaultBal.toFixed(6)} SOL`);

    if (agentBal < 0.1) {
      console.log(chalk.red(`\n❌ Agent balance too low. Fund at https://faucet.solana.com → ${agentWallet.address}\n`));
      return;
    }
    if (vaultBal < 0.05) {
      console.log(chalk.red(`\n❌ Vault balance too low. Fund at https://faucet.solana.com → ${vaultWallet.address}\n`));
      return;
    }

    const protocol = new MockDeFiProtocol(vaultWallet);
    const brain = new AgentBrain(opts.strategy);
    const agent = new AutonomousAgent({
      name: opts.name, wallet: agentWallet, brain, protocol,
      config: { tickMs: parseInt(opts.tickMs), maxTicks: parseInt(opts.ticks) },
    });

    await agent.start();
    const summary = agent.getSummary();
    console.log(chalk.cyan("\n📊 Agent Summary:"));
    console.log(`  Actions    : ${JSON.stringify(summary.actionSummary)}`);
    console.log(`  Confidence : ${summary.avgConfidence}`);
    console.log(`  On-chain Tx: ${summary.txLog.length}`);
    console.log(chalk.cyan("\n📊 Pool State:"));
    console.log(JSON.stringify(protocol.getPoolState(), null, 2));
  });

// demo — takes wallet names as arguments
program
  .command("demo <agentName> <vaultName>")
  .description("Full demo using YOUR saved wallets — no airdrop")
  .action(async (agentName, vaultName) => {
    console.log(chalk.cyan.bold("\n🎓 Solana Agentic Wallet v2 — Full Demo\n"));

    console.log(chalk.yellow("Step 1: Load saved wallets"));
    const agentWallet = await WalletFactory.create({ name: agentName, persist: true });
    const vaultWallet = await WalletFactory.create({ name: vaultName, persist: true });
    const agentBal = await agentWallet.getSOLBalance();
    const vaultBal = await vaultWallet.getSOLBalance();
    console.log(`  Agent : ${agentWallet.address} | ${agentBal.toFixed(6)} SOL`);
    console.log(`  Vault : ${vaultWallet.address} | ${vaultBal.toFixed(6)} SOL`);

    if (agentBal < 0.2) { console.log(chalk.red(`❌ Fund agent at https://faucet.solana.com → ${agentWallet.address}`)); return; }
    if (vaultBal < 0.05) { console.log(chalk.red(`❌ Fund vault at https://faucet.solana.com → ${vaultWallet.address}`)); return; }

    console.log(chalk.yellow("\nStep 2: Transaction simulation (preflight)"));
    const { Transaction, SystemProgram, LAMPORTS_PER_SOL } = require("@solana/web3.js");
    const testTx = new Transaction().add(SystemProgram.transfer({ fromPubkey: agentWallet.publicKey, toPubkey: vaultWallet.publicKey, lamports: 1000 }));
    const sim = await agentWallet.simulateTransaction(testTx);
    console.log(`  Result: ${sim.ok ? "✅ PASS" : "❌ FAIL"} | CU: ${sim.unitsConsumed}`);

    console.log(chalk.yellow("\nStep 3: Priority fee estimation"));
    const fee = await agentWallet._getEstimatedPriorityFee();
    console.log(`  Fee: ${fee} microLamports/CU`);

    console.log(chalk.yellow("\nStep 4: Protocol — deposit, swap, withdraw"));
    const protocol = new MockDeFiProtocol(vaultWallet);
    await protocol.deposit(agentWallet, 0.2);
    await protocol.swap(agentWallet, 0.05);
    const pos = protocol.getAgentPosition(agentWallet);
    if (pos.shares > 0.01) await protocol.withdraw(agentWallet, pos.shares * 0.5);

    console.log(chalk.yellow("\nStep 5: WebSocket balance subscription"));
    const subId = agentWallet.subscribeToBalance(({ sol }) => console.log(`  🔔 WS: balance = ${sol.toFixed(6)} SOL`));
    console.log(`  Subscribed (id: ${subId}) — waiting 2s...`);
    await new Promise(r => setTimeout(r, 2000));
    await agentWallet.unsubscribeAll();

    console.log(chalk.yellow("\nStep 6: AgentBrain decision"));
    const brain = new AgentBrain("balanced");
    const decision = await brain.decide({ solBalance: await agentWallet.getSOLBalance(), poolPosition: protocol.getAgentPosition(agentWallet), poolState: protocol.getPoolState(), tick: 1 });
    console.log(`  Decision: ${decision.action} | confidence: ${decision.confidence}`);
    console.log(`  Reason  : ${decision.reason}`);

    const finalBal = await agentWallet.getSOLBalance();
    console.log(chalk.green(`\n✅ Demo complete!`));
    console.log(`  Final balance : ${finalBal.toFixed(6)} SOL`);
    console.log(`  Protocol txns : ${protocol.getTransactionLog().length}`);
    console.log(`  Wallet tx log : ${agentWallet.getTxLog().length} entries\n`);
  });

program.parse();
