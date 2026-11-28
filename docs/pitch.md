# TabProof: 3-minute pitch

About 150 words per minute. Lines in *[brackets]* are stage directions.

---

## 1. Problem (0:00–0:30)

Every spaza shop owner knows the tab. You take stock from your supplier today and pay at month-end. That tab lives in a notebook, and whoever holds the notebook decides what's owed.

The supplier can add a line. The trader can say "I never took that." Nobody can prove anything, so credit stays small, or it doesn't happen at all.

Putting every sale on-chain would fix trust, but nobody pays a gas fee on a R50 crate of cold drinks.

## 2. How it works (0:30–1:30)

TabProof keeps the tab off-chain and the trust on-chain.

**One:** the trader opens a tab and locks a bond in our contract on Avalanche. That's the only upfront transaction.

**Two:** every time they buy, the trader signs a voucher: "on tab 1, voucher number 5, I owe you 300 in total." It's a signature, not a transaction. It's free and instant, and it works on a bad connection.

**Three:** whenever the supplier wants paid, they submit the *latest* voucher. The contract checks the trader's signature and pays the difference since last time. They don't need every voucher, just the newest one.

**Four:** if the trader ever signs two vouchers that contradict each other, like the same number with different totals, or a newer voucher with a lower total, anyone can submit both. The contract slashes the whole bond to the supplier. Automatically, with no court.

**Five:** to get the bond back, the trader requests close. The supplier gets a challenge window to cash the last voucher or prove fraud. Only then does the refund go out.

## 3. Live demo (1:30–2:30)

*[Web app on screen, Snowtrace in a second tab]*

- *[Open tab]* I'm the trader. I open a tab with my supplier and lock the bond. *[Switch to Snowtrace]* There's the transaction on Fuji.
- *[Sign vouchers]* Now I buy three times: sign, sign, sign. No wallet popup for gas, no fee. These never touched the chain.
- *[Redeem]* Supplier side: redeem the latest voucher. *[Snowtrace]* The supplier got paid exactly what I signed for, in one transaction for three purchases.
- *[Click "Simulate cheat"]* Now I get greedy and sign a second voucher with the same number but a different total. The supplier's screen flags the contradiction straight away. *[Click "Prove fraud"]* The supplier submits both signatures. *[Snowtrace]* `TraderSlashed`: the whole bond goes to the supplier, and the tab is closed.

## 4. Why blockchain (2:30–3:00)

Why not just a shared spreadsheet? Because a spreadsheet belongs to whoever holds it, and they can edit it.

Here neither side holds the money. The contract does: a neutral escrow both sides can trust, one that enforces the penalty by itself. The trader's own signature is the only thing that can move funds, and cheating costs the trader everything.

Free day-to-day credit, with the chain as the referee. That's TabProof. Thank you.

---

**Backup if the network is slow:** show the redeem and slash transactions already in the README's demo-transactions table on Snowtrace, and run `npm test` to show all 22 scenarios passing.
