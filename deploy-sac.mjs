// Deploy SAC for our own asset (PAYX402) + mint to payer. v2
import fs from 'node:fs';
import { Keypair, Asset, Operation, TransactionBuilder, rpc, contract, nativeToScVal, Networks, xdr, Address } from '@stellar/stellar-sdk';

const PASS = Networks.TESTNET;
const RPC = 'https://soroban-testnet.stellar.org';
const server = new rpc.Server(RPC);
const env = fs.readFileSync(new URL('./.env', import.meta.url), 'utf8');
const payerSecret = env.trim().split(/\r?\n/).map(l => l.trim()).find(v => v.startsWith('S') && v.length > 55);
const payer = Keypair.fromSecret(payerSecret);
console.log('payer:', payer.publicKey());

let issuer;
try { issuer = Keypair.fromSecret(fs.readFileSync(new URL('./issuer.key', import.meta.url), 'utf8').trim()); console.log('reusing issuer:', issuer.publicKey()); }
catch {
  issuer = Keypair.random();
  const r = await fetch(`https://friendbot.stellar.org?addr=${issuer.publicKey()}`);
  console.log('issuer:', issuer.publicKey(), 'friendbot:', r.status);
  if (r.status !== 200) process.exit(1);
  fs.writeFileSync(new URL('./issuer.key', import.meta.url), issuer.secret(), { mode: 0o600 });
}

const asset = new Asset('PAYX402', issuer.publicKey());
const sacId = asset.contractId(PASS);
console.log('SAC id:', sacId);

// 1) deploy SAC
const iAcc = await server.getAccount(issuer.publicKey());
const tx = new TransactionBuilder(iAcc, { fee: 100000, networkPassphrase: PASS })
  .addOperation(Operation.createStellarAssetContract({ asset }))
  .setTimeout(60).build();
tx.sign(issuer);
let ok = false;
try {
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(issuer);
  const sent = await server.sendTransaction(prepared);
  console.log('deploy submitted:', sent.hash, sent.status);
  for (let i = 0; i < 30 && !ok; i++) {
    const g = await server.getTransaction(sent.hash);
    if (g.status === 'SUCCESS') { console.log('deploy SUCCESS'); ok = true; break; }
    if (g.status === 'FAILED') { console.log('deploy FAILED', String(g.resultXdr).slice(0, 120)); process.exit(1); }
    await new Promise(res => setTimeout(res, 2000));
  }
} catch (e) {
  if (String(e).includes('ExistingValue')) { console.log('SAC already deployed — skip'); ok = true; }
  else throw e;
}

// 2) payer trustline
const pAcc = await server.getAccount(payer.publicKey());
const t2 = new TransactionBuilder(pAcc, { fee: 5000, networkPassphrase: PASS })
  .addOperation(Operation.changeTrust({ asset, limit: '100000000' }))
  .setTimeout(60).build();
t2.sign(payer);
const s2 = await server.sendTransaction(t2);
for (let i = 0; i < 30; i++) {
  const g = await server.getTransaction(s2.hash);
  if (g.status === 'SUCCESS') { console.log('trustline SUCCESS'); break; }
  if (g.status === 'FAILED') { console.log('trustline FAILED'); process.exit(1); }
  await new Promise(res => setTimeout(res, 2000));
}

// 3) mint 1_000_000_000 stroops to payer — AssembledTransaction with issuer as source
const atx = await contract.AssembledTransaction.build({
  contractId: sacId, method: 'mint',
  args: [nativeToScVal(payer.publicKey(), { type: 'address' }), nativeToScVal(1_000_000_000n, { type: 'i128' })],
  networkPassphrase: PASS, rpcUrl: RPC, sourceAccount: issuer.publicKey(),
});
await atx.simulate();
const s3 = await atx.signAndSend({ signTransaction: (x) => { const t = typeof x === 'string' ? TransactionBuilder.fromXdr(x, PASS) : x; t.sign(issuer); return { signedTxXdr: t.toXDR(), signerAddress: issuer.publicKey() }; } });
console.log('mint:', s3.hash ?? JSON.stringify(s3).slice(0, 120), s3.status ?? '');
if ((s3.status ?? '') === 'SUCCESS') {
  fs.writeFileSync(new URL('./sac-token.json', import.meta.url), JSON.stringify({ sacId, issuer: issuer.publicKey(), asset: 'PAYX402', decimals: 7 }, null, 2));
  console.log('DONE sacId=' + sacId + ' issuer=' + issuer.publicKey());
}
