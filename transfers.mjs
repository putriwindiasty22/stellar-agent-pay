// POC 2 phase 4: transfers through the smart account (headless Ed25519 auth).
import {
  Address, Keypair, Networks, rpc, TransactionBuilder, Operation, xdr,
} from '@stellar/stellar-sdk';
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, resimulateAndAssemble } from 'smart-account-kit';
import { signAdminAuthEntry } from './headless-admin.mjs';
import fs from 'fs';

const HERE = new URL('.', import.meta.url);
const state = JSON.parse(fs.readFileSync(new URL('./smart-account.state.json', HERE)));
const rule = JSON.parse(fs.readFileSync(new URL('./smart-account.rule.json', HERE)));
const secret = fs.readFileSync(new URL('./.env', HERE), 'utf8').trim();
const kp = Keypair.fromSecret(secret);

const CFG = {
  rpcUrl: 'https://soroban-testnet.stellar.org',
  passphrase: Networks.TESTNET,
  accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  nativeToken: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
};
const server = new rpc.Server(CFG.rpcUrl);
const scheme = KNOWN_AUTH_DIGEST_SCHEMES[CFG.accountWasmHash];
const edSigner = Ed25519Signer.fromSecret(secret, 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4');

const scv = (addr) => xdr.ScVal.scvAddress(Address.fromString(addr).toScAddress());
const amt = (n) => xdr.ScVal.scvI128(new xdr.Int128Parts({ lo: n, hi: 0n }));

const RECIPIENT = kp.publicKey(); // send back to the operator wallet (loop)

async function smartTransfer(amountRaw, label) {
  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(CFG.nativeToken).toScAddress(),
    functionName: 'transfer',
    args: [scv(state.contractId), scv(RECIPIENT), amt(amountRaw)],
  }));
  const acct = await server.getAccount(kp.publicKey());
  const raw = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: CFG.passphrase })
    .addOperation(Operation.invokeHostFunction({ func, auth: [] }))
    .setTimeout(60).build();
  const sim = await server.simulateTransaction(raw);
  if (sim.error) throw new Error(label + ' sim error: ' + String(sim.error).slice(0, 300));
  const entries = sim.result.auth;
  if (!entries || !entries.length) throw new Error(label + ': no auth entries from simulation');
  const latest = (await server.getLatestLedger()).sequence;
  const signed = [];
  for (const e of entries) {
    signed.push(await signAdminAuthEntry(e, edSigner, {
      networkPassphrase: CFG.passphrase,
      authDigestScheme: scheme,
      contextRuleIds: [rule.ruleId],
      expiration: latest + 100,
    }));
  }
  const tx = await resimulateAndAssemble(
    { rpc: server, networkPassphrase: CFG.passphrase, timeoutInSeconds: 60 },
    await server.getAccount(kp.publicKey()), func, signed,
  );
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  let r = sent;
  for (let i = 0; i < 30 && (r.status === 'PENDING' || r.status === 'NOT_FOUND'); i++) {
    await new Promise(s => setTimeout(s, 2000));
    r = await server.getTransaction(r.hash);
  }
  console.log(label + ' ->', r.status);
  if (r.status === 'SUCCESS') console.log('  tx:', sent.hash);
  else {
    const m = JSON.stringify(r.resultXdr ?? '');
    console.log('  result:', m.slice(0, 300));
    if (/3221|SpendingLimit/.test(String(r))) console.log('  🛡 GUARDRAIL WORKED (SpendingLimitExceeded)');
  }
  return r;
}

console.log('smart account:', state.contractId, '| rule:', rule.ruleId, '| limit:', rule.limit, 'stroops/day');
console.log('--- TEST 1b: 0.5 XLM (limit already 2/2 today -> should be REJECTED) ---');
try { await smartTransfer(500_000n, 'TEST1b'); } catch(e){ console.log('TEST1b rejected:', String(e.message).slice(0,150)); }
console.log('DONE');
