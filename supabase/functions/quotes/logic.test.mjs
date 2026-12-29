// Run with: node --test supabase/functions/quotes/logic.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanLines, depositFor, dueNow, emailFor, isEmail, money, paidSum, planPayment, ukMobile } from "./logic.js";

test("lines: totals in pence, and bad input is refused", () => {
  assert.deepEqual(cleanLines([{ d: " Roof ", p: 85000 }, { d: "Gutters", p: 12050 }]), { lines: [{ d: "Roof", p: 85000 }, { d: "Gutters", p: 12050 }], total: 97050 });
  for (const bad of [null, [], [{ d: "", p: 100 }], [{ d: "x", p: -1 }], [{ d: "x", p: 1.5 }], [{ d: "x", p: "100" }], [{ d: "x", p: null }], [{ d: "x", p: 0 }], [{ d: "x", p: 10000001 }]]) assert.ok(cleanLines(bad).error, JSON.stringify(bad));
});
test("what's due follows the stage and what's been paid", () => {
  const d = { total: 97000, deposit: depositFor(97000, 20) };
  assert.equal(d.deposit, 19400);
  assert.equal(dueNow({ ...d, status: "sent" }, 0), 0);
  assert.equal(dueNow({ ...d, status: "accepted" }, 0), 19400);
  assert.equal(dueNow({ ...d, status: "accepted" }, 19400), 0);
  assert.equal(dueNow({ ...d, status: "invoiced" }, 19400), 77600);
  assert.equal(dueNow({ ...d, status: "paid" }, 97000), 0);
  assert.equal(paidSum([{ amount: 19400, refunded: 400 }, { amount: 1000, refunded: 0 }]), 20000);
});
test("money, emails and mobiles", () => {
  assert.equal(money(97000), "£970"); assert.equal(money(97050), "£970.50"); assert.equal(money(123456700), "£1,234,567");
  assert.ok(isEmail("a@b.co.uk")); for (const x of ["a@b", "a b@c.com", "a@b.com,c@d.com", ""]) assert.ok(!isEmail(x), x);
  assert.equal(ukMobile("07700 900123"), "+447700900123"); assert.equal(ukMobile("+44 7700 900123"), "+447700900123"); assert.equal(ukMobile("01632 960000"), null);
});
test("emails escape what people typed", () => {
  const m = emailFor({ kind: "quote", doc: { number: 1001, to_name: "<b>Al", lines: [{ d: "<script>", p: 100 }], note: "<i>", total: 100 }, biz: { business_name: "A & B\nX" }, link: "https://x/#1", due: 0 });
  assert.ok(!/<script>|<b>|<i>/.test(m.html)); assert.ok(!m.subject.includes("\n"));
});
test("Stripe events: only finished, real payments on a cleaner's account count", () => {
  const o = { id: "cs_1", mode: "payment", payment_status: "paid", currency: "gbp", amount_total: 500, payment_intent: "pi_1", metadata: { foner_doc: "d" } };
  const ev = (x = {}, e = {}) => planPayment({ type: "checkout.session.completed", account: "acct_1", data: { object: { ...o, ...x } }, ...e });
  assert.deepEqual(ev(), { kind: "paid", docId: "d", session: "cs_1", intent: "pi_1", amount: 500 });
  assert.equal(ev({ payment_status: "unpaid" }).kind, "ignore"); assert.equal(ev({}, { account: undefined }).kind, "ignore"); assert.equal(ev({ metadata: {} }).kind, "ignore");
  assert.deepEqual(planPayment({ type: "charge.refunded", account: "acct_1", data: { object: { payment_intent: "pi_1", amount_refunded: 200 } } }), { kind: "refund", intent: "pi_1", refunded: 200 });
});
