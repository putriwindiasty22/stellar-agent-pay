// POC 2 (v2): Smart account + spending-limit policy, fully headless (Ed25519).
// Flow: deploy (no ctor policies) -> add CallContract(XLM SAC) rule + spending-limit
//       -> fund -> transfer within limit (ok) -> over limit (reverts SpendingLimitExceeded).
import {
  Address, Keypair, Networks, rpc, TransactionBuilder, Operation,
  contract as scContract, hash as sha256, xdr,
} from '@stellar/stellar-sdk';
import { Client as SmartAccountClient } from 'smart-account-kit-bindings';
import {
  Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES,
  createSpendingLimitParams, resimulateAndAssemble,
} from 'smart-account-kit';
import { signAdminAuthEntry } from './headless-admin.mjs';
import fs from 'fs';

const HERE = new URL('.', import.meta.url);
const secret = fs.readFileSync(new URL('./.env', HERE), 'utf8').trim();
const kp = Keypair.fromSecret(secret);
const kpRaw = kp;

const CFG = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
  accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  ed25519Verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
  nativeToken: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
};
const server = new rpc.Server(CFG.rpcUrl, { allowHttp: false });
const scheme = KNOWN_AUTH_DIGEST_SCHEMES[CFG.accountWasmHash];
if (!scheme) throw new Error('unknown auth digest scheme for account wasm');
const edSigner = Ed25519Signer.fromSecret(secret, CFG.ed25519Verifier);

// ---------- helpers ----------
async function signAndSendHeadless(assembled, contextRuleIds) {
  const built = assembled.built;
  const op = built.operations[0];
  if (op.type !== 'invokeHostFunction') throw new Error('expected invokeHostFunction, got ' + op.type);
  const latest = await server.getLatestLedger();
  const entries = op.auth ?? [];
  const signedEntries = [];
  for (const e of entries) {
    signedEntries.push(await signAdminAuthEntry(e, edSigner, {
      networkPassphrase: CFG.passphrase,
      authDigestScheme: scheme,
      contextRuleIds,
      expiration: latest.sequence + 100,
    }));
  }
  const acct = await server.getAccount(kpRaw.publicKey());
  const tx = await resimulateAndAssemble(
    { rpc: server, networkPassphrase: CFG.passphrase, timeoutInSeconds: 60 },
    acct, op.func, signedEntries,
  );
  tx.sign(kpRaw);
  const sent = await server.sendTransaction(tx);
  console.log('sent:', sent.status, sent.hash);
  if (sent.status !== 'PENDING' && sent.status !== 'SUCCESS') throw new Error('send failed: ' + JSON.stringify(sent));
  let r = sent;
  for (let i = 0; i < 30 && (r.status === 'PENDING' || r.status === 'NOT_FOUND'); i++) {
    await new Promise(s => setTimeout(s, 2500));
    r = await server.getTransaction(r.hash);
  }
  return r;
}

// ---------- phase 1: deploy ----------
const stateFile = new URL('./smart-account.state.json', HERE);
let contractId;
// fixed credential id (persisted) -> deterministic contract address via kit's derivation
const credIdHex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const { deriveContractAddress } = await import('/root/stellar-agent-pay/node_modules/smart-account-kit/dist/utils.js');
const { base64UrlDecode } = await import('/root/stellar-agent-pay/node_modules/smart-account-kit/dist/bytes.js');
const credB64u = Buffer.from(credIdHex, 'hex').toString('base64url');
const salt = sha256(base64UrlDecode(credB64u));
if (fs.existsSync(stateFile)) {
  contractId = JSON.parse(fs.readFileSync(stateFile)).contractId;
  console.log('reusing smart account:', contractId);
} else {
  contractId = deriveContractAddress(base64UrlDecode(credB64u), kp.publicKey(), CFG.passphrase);
  fs.writeFileSync(stateFile, JSON.stringify({ credIdHex, contractId, wasmHash: CFG.accountWasmHash }, null, 2));
  const deploy = await SmartAccountClient.deploy(
    { signers: [{ tag: 'External', values: [CFG.ed25519Verifier, kp.rawPublicKey()] }], policies: new Map() },
    { networkPassphrase: CFG.passphrase, rpcUrl: CFG.rpcUrl, wasmHash: CFG.accountWasmHash,
      publicKey: kp.publicKey(), salt, timeoutInSeconds: 60 },
  );
  const res = await deploy.signAndSend({
    signTransaction: (tx) => {
      const t = typeof tx === 'string' ? TransactionBuilder.fromXdr(tx, CFG.passphrase) : tx;
      t.sign(kpRaw);
      return { signedTxXdr: t.toXDR(), signerAddress: kpRaw.publicKey() };
    },
  });
  // confirm via manual polling (kit polling can miss slow ledger confirmations)
  let confirmed = false;
  const hashes = [res.hash, res.sendTransactionResponse?.hash].filter(Boolean);
  for (const h of [...new Set(hashes)]) {
    for (let i = 0; i < 40 && !confirmed; i++) {
      await new Promise(s => setTimeout(s, 2500));
      const tr = await server.getTransaction(h);
      if (tr.status === 'SUCCESS') { confirmed = true; console.log('deploy tx confirmed:', h); }
      if (tr.status === 'FAILED') throw new Error('deploy tx FAILED: ' + tr.resultXdr);
    }
  }
  if (!confirmed) throw new Error('deploy tx not confirmed in time; rerun to reuse state (contractId ' + contractId + ')');
  console.log('smart account deployed:', contractId);
  fs.writeFileSync(stateFile, JSON.stringify({ credIdHex, contractId, wasmHash: CFG.accountWasmHash }, null, 2));
}

const client = new SmartAccountClient({ contractId, networkPassphrase: CFG.passphrase, rpcUrl: CFG.rpcUrl });

// ---------- phase 2: rule CallContract(native SAC) + spending-limit ----------
let rules;
try {
  rules = await client.get_context_rules();
} catch (e) { console.log('rules read skipped:', String(e.message).slice(0,80)); }
console.log('rules:', JSON.stringify(rules?.result ?? rules ?? 'n/a').slice(0, 300));

let ruleId;
const ruleStateFile = new URL('./smart-account.rule.json', HERE);
if (fs.existsSync(ruleStateFile)) {
  ruleId = JSON.parse(fs.readFileSync(ruleStateFile)).ruleId;
  console.log('reusing rule:', ruleId);
} else {
  const limit = 20_000_000n; // 2 XLM per day
  const { convertPolicyParams } = await import('/root/stellar-agent-pay/node_modules/smart-account-kit/dist/kit/policies-ops.js');
const params = convertPolicyParams('spending_limit', createSpendingLimitParams(limit, 17280));
  const addRule = await client.add_context_rule({
    context_type: { tag: 'CallContract', values: [CFG.nativeToken] },
    name: 'agent-xlm-limit',
    valid_until: null,
    signers: [{ tag: 'External', values: [CFG.ed25519Verifier, kp.rawPublicKey()] }],
    policies: new Map([[CFG.spendingLimitPolicy, params]]),
  }, { signAndSend: false });
  const res = await signAndSendHeadless(addRule, [0]);
  if (res.status !== 'SUCCESS') throw new Error('add rule failed: ' + JSON.stringify(res).slice(0, 500));
  const retRaw = res.returnValueXdr ?? res.returnValue ?? res.resultValueXdr ?? null;
  console.log('rule added, raw result:', retRaw ? String(retRaw).slice(0, 120) : JSON.stringify(Object.keys(res)));
  // find "id" symbol key in the ContextRule map xdr (struct: alphabetical keys)
  const hex = Buffer.from(String(retRaw), 'base64').toString('hex');
  const m = hex.match(/00000002(69|64)/) // symbol len 2 'id' => 000000026964
  const idx = hex.indexOf('000000026964');
  if (idx >= 0) ruleId = parseInt(hex.slice(idx + 16, idx + 24), 16);
  else ruleId = 1;
  fs.writeFileSync(ruleStateFile, JSON.stringify({ ruleId, limit: limit.toString() }));
  console.log('rule id:', ruleId);
}

// ---------- phase 3: fund smart account with XLM (classic SAC transfer) ----------
const fundState = JSON.parse(fs.readFileSync(ruleStateFile));
if (!fundState.funded) {
  const scv = (addr) => xdr.ScVal.scvAddress(Address.fromString(addr).toScAddress());
  const amount = xdr.ScVal.scvI128(new xdr.Int128Parts({ lo: 5_000_000n, hi: 0n }));
  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(CFG.nativeToken).toScAddress(),
    functionName: 'transfer',
    args: [scv(kp.publicKey()), scv(contractId), amount],
  }));
  const acct = await server.getAccount(kp.publicKey());
  const latest = (await server.getLatestLedger()).sequence;
  const raw = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: CFG.passphrase })
    .addOperation(Operation.invokeHostFunction({ func, auth: [] }))
    .setTimeout(60).build();
  raw.sign(kpRaw);
  const sim = await server.simulateTransaction(raw);
  console.log('fund sim keys:', Object.keys(sim));
  if (sim.error) throw new Error('fund sim error: ' + String(sim.error).slice(0, 300));
  const prepped = rpc.assembleTransaction(raw, sim).build();
  prepped.sign(kpRaw);
  const sent = await server.sendTransaction(prepped);
  let r = sent;
  for (let i = 0; i < 30 && r.status === 'PENDING'; i++) { await new Promise(s2 => setTimeout(s2, 2000)); r = await server.getTransaction(sent.hash); }
  console.log('funded 5 XLM:', r.status);
  if (r.status === 'SUCCESS') { fundState.funded = true; fs.writeFileSync(ruleStateFile, JSON.stringify(fundState)); }
} else {
  console.log('smart account already funded');
}

console.log('PHASES 1-3 DONE — transfers come next');
