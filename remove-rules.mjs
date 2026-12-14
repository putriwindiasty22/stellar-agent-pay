// Remove duplicate context rules (1,2,4,5,6) from the smart account, keep rule 3.
// Uses the proven headless admin path from guardrail.mjs.
import fs from 'node:fs';
import { Keypair, Networks, rpc } from '@stellar/stellar-sdk';
import { Client } from 'smart-account-kit-bindings';
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, resimulateAndAssemble } from 'smart-account-kit';
import { signAdminAuthEntry } from './headless-admin.mjs';

const CFG = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
  accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  ed25519Verifier: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
};
const state = JSON.parse(fs.readFileSync('smart-account.state.json', 'utf8'));
const secret = fs.readFileSync('.env', 'utf8').trim();
const kp = Keypair.fromSecret(secret);
const server = new rpc.Server(CFG.rpcUrl);
const scheme = KNOWN_AUTH_DIGEST_SCHEMES[CFG.accountWasmHash];
const edSigner = Ed25519Signer.fromSecret(secret, CFG.ed25519Verifier);

async function signAndSendHeadless(assembled, contextRuleIds) {
  const built = assembled.built;
  const op = built.operations[0];
  const latest = await server.getLatestLedger();
  const signedEntries = [];
  for (const e of (op.auth ?? [])) {
    signedEntries.push(await signAdminAuthEntry(e, edSigner, {
      networkPassphrase: CFG.passphrase,
      authDigestScheme: scheme,
      contextRuleIds,
      expiration: latest.sequence + 100,
    }));
  }
  const acct = await server.getAccount(kp.publicKey());
  const tx = await resimulateAndAssemble(
    { rpc: server, networkPassphrase: CFG.passphrase, timeoutInSeconds: 60 },
    acct, op.func, signedEntries,
  );
  tx.sign(kp);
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

const client = new Client({ contractId: state.contractId, networkPassphrase: CFG.passphrase, rpcUrl: CFG.rpcUrl });
const REMOVE = process.argv[2] ? [parseInt(process.argv[2], 10)] : [2, 4, 5, 6];
const exists = async (id) => (await client.get_context_rule({ context_rule_id: id }).then(r => !!r.result, () => false));
for (const id of REMOVE) {
  if (!(await exists(id))) { console.log(`rule ${id} already gone, skip`); continue; }
  const tx = await client.remove_context_rule({ context_rule_id: id }, { signAndSend: false });
  const res = await signAndSendHeadless(tx, [0]);
  if (res.status !== 'SUCCESS') { console.log(`rule ${id} remove FAILED:`, JSON.stringify(res).slice(0, 300)); continue; }
  console.log(`rule ${id} removed ✅`);
}
const count = await client.get_context_rules_count();
console.log('rules remaining:', JSON.stringify(count.result));
const r3 = await client.get_context_rule({ context_rule_id: 3 });
console.log('rule 3 intact:', r3.result?.id === 3 ? 'YES' : JSON.stringify(r3).slice(0, 120));
