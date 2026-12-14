// Headless admin signing for smart-account mutations (same crypto as kit's
// signAuthEntryWithSigners, without the mutation guard — our own script).
import { xdr } from '@stellar/stellar-sdk';
import { computeEntryAuthDigest } from 'smart-account-kit';
const ap = await import('/root/stellar-agent-pay/node_modules/smart-account-kit/dist/kit/auth-payload.js');
const { readAuthPayload, upsertAuthPayloadSigner, withUpdatedAddressCredentials, writeAuthPayload, getAddressCredentials } = ap;
const { toAuthEntry } = await import('/root/stellar-agent-pay/node_modules/smart-account-kit/dist/kit/auth-entry-input.js');
const { toCompatBuffer } = await import('/root/stellar-agent-pay/node_modules/smart-account-kit/dist/bytes.js');

export async function signAdminAuthEntry(entry, signer, opts) {
  const decoded = toAuthEntry(entry);
  let signed = decoded === entry ? xdr.SorobanAuthorizationEntry.fromXdr(decoded.toXdr()) : decoded;
  const credentials = getAddressCredentials(signed.credentials);
  const existingExpiration = credentials.signatureExpirationLedger;
  const expiration = opts.expiration ?? existingExpiration;
  if (!expiration) throw new Error('expiration required');
  const authPayload = readAuthPayload(credentials.signature);
  // sanitize: always rebuild the signer set — parsed payload signers may hold
  // raw ScVal shapes (entries built by the bindings client); we re-add ours.
  authPayload.signers = new Map();
  const { authDigest } = computeEntryAuthDigest(opts.networkPassphrase, signed, expiration, opts.contextRuleIds, opts.authDigestScheme);
  const sigBytes = await signer.signAuthDigest(authDigest);
  upsertAuthPayloadSigner(authPayload, signer.signer, toCompatBuffer(sigBytes));
  authPayload.context_rule_ids = [...opts.contextRuleIds];
  if (process.env.DEBUG_AUTH) console.log('payload signers before write:', [...authPayload.signers.keys()].map(s=>JSON.stringify(s)));
  signed = withUpdatedAddressCredentials(signed, {
    signatureExpirationLedger: expiration,
    signature: writeAuthPayload(authPayload),
  });
  return signed;
}
