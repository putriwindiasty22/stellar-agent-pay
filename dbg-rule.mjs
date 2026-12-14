import { Keypair, Networks, rpc, TransactionBuilder, xdr, Operation } from '@stellar/stellar-sdk';
import { Client as SmartAccountClient } from 'smart-account-kit-bindings';
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, signAuthEntryWithSigners, createSpendingLimitParams } from 'smart-account-kit';
import { convertPolicyParams } from '/root/stellar-agent-pay/node_modules/smart-account-kit/dist/kit/policies-ops.js';
import fs from 'fs';
const state = JSON.parse(fs.readFileSync('smart-account.state.json'));
const secret = fs.readFileSync('.env','utf8').trim();
const kp = Keypair.fromSecret(secret);
const CFG = { rpcUrl:'https://soroban-testnet.stellar.org', passphrase: Networks.TESTNET,
  accountWasmHash:'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  ed25519Verifier:'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  spendingLimitPolicy:'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
  nativeToken:'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' };
const server = new rpc.Server(CFG.rpcUrl);
const scheme = KNOWN_AUTH_DIGEST_SCHEMES[CFG.accountWasmHash];
console.log('scheme:', scheme?.name ?? JSON.stringify(scheme).slice(0,80));
const edSigner = Ed25519Signer.fromSecret(secret, CFG.ed25519Verifier);
const client = new SmartAccountClient({ contractId: state.contractId, networkPassphrase: CFG.passphrase, rpcUrl: CFG.rpcUrl });
const limit = 20_000_000n;
const params = convertPolicyParams('spending_limit', createSpendingLimitParams(limit, 17280));
const tx = await client.add_context_rule({
  context_type: { tag: 'CallContract', values: [CFG.nativeToken] },
  name: 'agent-xlm-limit',
  valid_until: null,
  signers: [{ tag: 'External', values: [CFG.ed25519Verifier, kp.rawPublicKey()] }],
  policies: new Map([[CFG.spendingLimitPolicy, params]]),
}, { signAndSend: false });
const built = tx.built;
const op = built.operations[0];
console.log('auth entries:', (op.auth ?? []).length);
const latest = (await server.getLatestLedger()).sequence;
const signed = [];
for (const e of (op.auth ?? [])) {
  console.log('entry keys:', Object.keys(e), e.credentials ? typeof e.credentials : 'no fn');
  signed.push(await signAuthEntryWithSigners(e, [edSigner], { networkPassphrase: CFG.passphrase, authDigestScheme: scheme, contextRuleIds: [0], expiration: latest + 100 }));
}
// rebuild tx with signed entries and simulate with diagnostics
const acct = await server.getAccount(kp.publicKey());
const rawTx = new TransactionBuilder(acct, { fee: built.fee, networkPassphrase: CFG.passphrase })
  .addOperation(Operation.invokeHostFunction({ func: op.func, auth: signed }))
  .setTimeout(60).build();
const sim = await server.simulateTransaction(rawTx);
console.log('sim status:', sim.status ?? sim.error);
if (sim.error) console.log('sim error:', String(sim.error).slice(0,500));
(sim.events ?? []).forEach(ev => console.log('event:', ev.type ?? '', String(ev).slice(0,200)));
console.log('sim ok?', sim.status === 'SUCCESS');
