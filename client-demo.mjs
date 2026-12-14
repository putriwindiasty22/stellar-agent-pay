// x402 client: pays PAYX402 to unlock http://localhost:8899/content
import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { ExactStellarScheme, createEd25519Signer } from '@x402/stellar';
import fs from 'node:fs';

const payerSecret = fs.readFileSync(new URL('./.env', import.meta.url), 'utf8').trim();
const signer = createEd25519Signer(payerSecret);
console.log('payer:', signer.address);

const client = new x402Client().register('stellar:testnet', new ExactStellarScheme(signer));
client.setSpendControls(false);
const fetchPay = wrapFetchWithPayment(fetch, client);

const res = await fetchPay('http://localhost:8899/content');
console.log('status:', res.status);
console.log('body:', (await res.text()).slice(0, 300));
console.log('payment-response:', res.headers.get('x-payment-response')?.slice(0, 250) ?? null);
