// Stellar Agent Pay — self-hosted x402 server (resource + facilitator in one process)
// GET /content is paywalled: exact scheme, PAYX402 (our own SAC), settled on-chain by the facilitator.
// Usage: node server-demo.mjs  →  then `node client-demo.mjs` to pay & access.
import http from 'node:http';
import { Keypair } from '@stellar/stellar-sdk';
import { x402ResourceServer, x402HTTPResourceServer } from '@x402/core/server';
import { createEd25519Signer } from '@x402/stellar';
import { x402Facilitator } from '@x402/core/facilitator';
import { ExactStellarScheme as FacStellarExact } from '@x402/stellar/exact/facilitator';
import { ExactStellarScheme as ResStellarExact } from '@x402/stellar/exact/server';
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from '@x402/core/http';
import fs from 'node:fs';

const PASS = 'Test SDF Network ; September 2015';
const { sacId, issuer } = JSON.parse(fs.readFileSync(new URL('./sac-token.json', import.meta.url), 'utf8'));

const issuerKp = Keypair.fromSecret(fs.readFileSync(new URL('./issuer.key', import.meta.url), 'utf8').trim());
let receiver;
try { receiver = Keypair.fromSecret(fs.readFileSync(new URL('./merchant.key', import.meta.url), 'utf8').trim()); console.log('merchant receiver:', receiver.publicKey()); }
catch {
  receiver = Keypair.random();
  const rf = await fetch(`https://friendbot.stellar.org?addr=${receiver.publicKey()}`);
  console.log('receiver:', receiver.publicKey(), 'funded:', rf.status);
  fs.writeFileSync(new URL('./merchant.key', import.meta.url), receiver.secret(), { mode: 0o600 });
}
const receiverAddr = receiver.publicKey(); // merchant receives PAYX402

// facilitator: settles payments on-chain; signer pays the fees (areFeesSponsored)
const facSigner = createEd25519Signer(issuerKp.secret());
const facScheme = new FacStellarExact([facSigner], { areFeesSponsored: true });
const facilitator = new x402Facilitator().register('stellar:testnet', facScheme);

const resource = new x402ResourceServer(facilitator);
resource.register('stellar:testnet', new ResStellarExact());
const routes = {
  '/content': {
    accepts: {
      scheme: 'exact',
      network: 'stellar:testnet',
      payTo: receiverAddr,
      price: { asset: sacId, amount: '100000' }, // 0.01 PAYX402 (7 decimals)
      asset: sacId,
      maxTimeoutSeconds: 300,
      extra: { areFeesSponsored: true },
    },
    resource: 'http://localhost:8899/content',
    description: 'Stellar Agent Pay protected content',
    mimeType: 'application/json',
  },
};
const httpServer = new x402HTTPResourceServer(resource, routes);
await httpServer.initialize();
console.log('resource server initialized');

const node = http.createServer(async (req, res) => {
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  const ctx = {
    method: 'GET', path: req.url,
    headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
    url: `http://localhost:8899${req.url}`,
    adapter: {
      getHeader: (n) => ctx.headers[n.toLowerCase()],
      getMethod: () => 'GET',
      getPath: () => req.url,
      getUrl: () => `http://localhost:8899${req.url}`,
      getAcceptHeader: () => 'application/json',
      getUserAgent: () => 'x402-demo',
    },
  };
  try {
    const result = await httpServer.processHTTPRequest(ctx, {});
    if (result.response?.status === 402 || result.type === 'payment_required' || result.type === 'unpaid') {
      const pr = result.paymentRequired ?? result.response?.paymentRequired;
      const body = result.response?.body ?? { error: 'Payment required' };
      const hdr = result.response?.headers?.['PAYMENT-REQUIRED'] ?? (pr ? encodePaymentRequiredHeader(pr) : null);
      res.writeHead(402, { 'Content-Type': 'application/json', ...(hdr ? { 'payment-required': hdr } : {}) });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
      console.log('402 sent for', req.url);
      return;
    }
    if (result.type === 'payment-verified' || result.type === 'payment-settled') {
      let settle = result.settlement ?? result.settleResponse;
      if (!settle) {
        const sr = await httpServer.processSettlement(result.paymentPayload, result.paymentRequirements, result.declaredExtensions, ctx, undefined, result.beforeHandlerSettlement);
        settle = sr.result ?? sr;
        if (sr.success === false) {
          res.writeHead(402, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: sr.errorReason ?? 'settlement failed' }));
          console.log('settle failed:', sr.errorReason);
          return;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'payment-response': encodePaymentResponseHeader(settle) });
      res.end(JSON.stringify({ content: '🔥 Paywalled content unlocked!', payer: result.paymentPayload?.accepted?.payer ?? null, settlement: settle }));
      console.log('200 paid access — settled:', JSON.stringify(settle).slice(0, 140));
      return;
    }
    console.log('unknown result type:', result.type, JSON.stringify(result).slice(0, 200));
    res.writeHead(500); res.end('unknown');
  } catch (e) {
    console.error('server error:', e.message);
    res.writeHead(500); res.end(e.message);
  }
});
node.listen(8899, () => console.log('x402 demo server on http://localhost:8899/content'));
