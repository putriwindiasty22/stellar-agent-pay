import { Keypair, Asset, Operation, TransactionBuilder, Networks } from '@stellar/stellar-sdk';
const kp = Keypair.random();
const fund = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
console.log('new agent wallet:', kp.publicKey(), '| friendbot:', fund.status);
if (fund.status !== 200) process.exit(1);
const usdc = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3GP3SFHRSCWQJY3WTWCDQCTC4KS'); // USDC testnet issuer
const acc = await (await fetch(`https://horizon-testnet.stellar.org/accounts/${kp.publicKey()}`)).json();
const seq = acc.sequence;
const tx = new TransactionBuilder(new Keypair('X').publicKey() ? new stellar.Account(kp.publicKey(), seq) : null, { fee: 10000, networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.changeTrust({ asset: usdc }))
  .setTimeout(60)
  .build();
import { Account as stellarAccount } from '@stellar/stellar-sdk';
