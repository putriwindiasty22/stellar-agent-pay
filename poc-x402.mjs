import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { ExactStellarScheme } from '@x402/stellar';
import { Keypair } from '@stellar/stellar-sdk';

const kp = Keypair.random();
console.log('agent wallet:', kp.publicKey());
const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
console.log('friendbot:', r.status);
if (r.status !== 200) { console.log((await r.text()).slice(0,200)); process.exit(1); }
const bal = await (await fetch(`https://horizon-testnet.stellar.org/accounts/${kp.publicKey()}`)).json();
console.log('XLM balance:', bal.balances?.[0]?.balance);

const client = new x402Client().register('stellar:testnet', new ExactStellarScheme(kp));
const fetchPay = wrapFetchWithPayment(fetch, client);
const res = await fetchPay('https://stellar.org/x402-demo/api/protected/testnet');
console.log('status:', res.status);
console.log('body:', (await res.text()).slice(0, 200));
console.log('payment-response:', res.headers.get('PAYMENT-RESPONSE')?.slice(0, 250) ?? null);
