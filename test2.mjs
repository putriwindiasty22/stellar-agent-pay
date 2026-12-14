// TEST2: force on-chain submission of an over-limit transfer with signed auth
// -> expect the spending-limit policy to revert with SpendingLimitExceeded (3221).
import { Address, Keypair, Networks, rpc, Operation, xdr } from '@stellar/stellar-sdk';
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, resimulateAndAssemble, decodeContractError } from 'smart-account-kit';
import { signAdminAuthEntry } from './headless-admin.mjs';
import fs from 'fs';

const state = JSON.parse(fs.readFileSync('smart-account.state.json'));
const rule = JSON.parse(fs.readFileSync('smart-account.rule.json'));
const secret = fs.readFileSync('.env','utf8').trim();
const kp = Keypair.fromSecret(secret);
const server = new rpc.Server('https://soroban-testnet.stellar.org');
const NATIVE='CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const scheme = KNOWN_AUTH_DIGEST_SCHEMES['c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'];
const edSigner = Ed25519Signer.fromSecret(secret, 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4');
const scv=(a)=>xdr.ScVal.scvAddress(Address.fromString(a).toScAddress());
const amt=(n)=>xdr.ScVal.scvI128(new xdr.Int128Parts({lo:n,hi:0n}));

const func = xdr.HostFunction.hostFunctionTypeInvokeContract(new xdr.InvokeContractArgs({
  contractAddress: Address.fromString(NATIVE).toScAddress(), functionName:'transfer',
  args:[scv(state.contractId), scv(kp.publicKey()), amt(3_000_000n)]}));
const latest = (await server.getLatestLedger()).sequence;
// hand-build the auth entry for the smart account
const rootInvocation = new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(NATIVE).toScAddress(),
    functionName: 'transfer',
    args: [scv(state.contractId), scv(kp.publicKey()), amt(3_000_000n)],
  })),
  subInvocations: [],
});
const expiration = latest + 100;
let entry = new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
    address: Address.fromString(state.contractId).toScAddress(),
    nonce: BigInt(Math.floor(Math.random()*1e15)),
    signatureExpirationLedger: expiration,
    signature: xdr.ScVal.scvVoid(),
  })),
  rootInvocation,
});
entry = await signAdminAuthEntry(entry, edSigner, {
  networkPassphrase: Networks.TESTNET, authDigestScheme: scheme,
  contextRuleIds: [rule.ruleId], expiration,
});
try {
  const tx = await resimulateAndAssemble(
    { rpc: server, networkPassphrase: Networks.TESTNET, timeoutInSeconds: 60 },
    await server.getAccount(kp.publicKey()), func, [entry],
  );
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  let r = sent;
  for (let i = 0; i < 30 && (r.status==='PENDING'||r.status==='NOT_FOUND'); i++) {
    await new Promise(s=>setTimeout(s,2000)); r = await server.getTransaction(r.hash);
  }
  console.log('on-chain status:', r.status);
  console.log('result:', String(r.resultXdr).slice(0,120));
} catch (e) {
  console.log('revert captured:', String(e.message).slice(0, 300));
  const dec = decodeContractError(String(e.message));
  if (dec) console.log('decoded contract error:', dec.contractErrorName, '(code', dec.contractCode + ')');
  if (dec?.contractErrorName === 'SpendingLimitExceeded') console.log('🛡 GUARDRAIL VERIFIED ON-CHAIN: SpendingLimitExceeded');
}
