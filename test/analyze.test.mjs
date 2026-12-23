import { test } from "node:test";
import assert from "node:assert";
import { extractUrls, analyzeMessage, analyzePage, ruleVerdict } from "../src/analyze.mjs";

test("extracts url from whatsapp text", () => {
  assert.deepEqual(extractUrls("pay here https://singpost-redelivery-sg.xyz/pay now"), ["https://singpost-redelivery-sg.xyz/pay"]);
});
test("fake singpost scores high", () => {
  const m = "SingPost: pay $1.99 urgently within 24 hours, enter OTP https://singpost-redelivery-sg.xyz/pay";
  const a = analyzeMessage(m, extractUrls(m)[0]);
  assert.ok(a.score >= 60, `score ${a.score}`);
  assert.equal(ruleVerdict(a.score, 60, a.flags).risk, "HIGH");
});
test("real gov.sg scores low", () => {
  const m = "check your CPF at https://www.cpf.gov.sg";
  const a = analyzeMessage(m, extractUrls(m)[0]);
  assert.ok(a.score < 25, `score ${a.score}`);
});
test("page asking otp+card scores high", () => {
  const p = analyzePage({ title: "SingPost", text: "pay fee", inputs: ["nric", "card_number", "otp"] });
  assert.ok(p.score >= 60);
});

test("page rules match whole words, not letters inside other words", () => {
  const plain = analyzePage({ title: "Example Domain", inputs: ["shipping_address", "spinner"],
    text: "This domain is for use in documentation examples. Find the final details in our hotpot guide, discard old copies, accredited staff only." });
  assert.deepEqual(plain.flags, []);
  assert.equal(plain.score, 0);
  const has = (page, re) => analyzePage({ text: "", inputs: [], ...page }).flags.some((f) => re.test(f));
  for (const text of ["Enter your NRIC/FIN to continue", "FIN number", "your nric"]) assert.ok(has({ text }, /NRIC/), text);
  for (const input of ["pin", "atm_pin", "card-pin", "PIN code", "password"]) assert.ok(has({ inputs: [input] }, /password or PIN/), input);
  for (const page of [{ text: "Enter the OTP sent to you" }, { inputs: ["otpInput"] }, { inputs: ["sms_otp"] }]) assert.ok(has(page, /OTP/), JSON.stringify(page));
  for (const page of [{ text: "Enter your card details" }, { text: "credit cards accepted here" }, { inputs: ["cardNumber"] }, { inputs: ["cc-cvv"] }]) assert.ok(has(page, /card details/), JSON.stringify(page));
});
