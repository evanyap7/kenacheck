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
