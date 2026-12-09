import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { cardArchiveText, checkCard, MAX_CARD_BYTES } from "../src/lib/cards.ts";

const facts = {
    type: "AdaptiveCard",
    body: [
        { type: "TextBlock", text: "Daily cost report" },
        { type: "FactSet", facts: [{ title: "Spend", value: "$1,240" }] },
    ],
};

function accepted(result: ReturnType<typeof checkCard>): Record<string, unknown> {
    assert.ok("card" in result, "note" in result ? result.note : "");
    return result.card as unknown as Record<string, unknown>;
}

function refused(result: ReturnType<typeof checkCard>): string {
    assert.ok("note" in result, "expected a refusal");
    assert.match(result.note, /^Nothing was sent/);
    return result.note;
}

test("R1: a card without a version gets 1.5 and the text as fallbackText, on a copy", () => {
    const given = structuredClone(facts);
    const card = accepted(checkCard(given, "Daily cost report 2026-12-09"));
    assert.equal(card.version, "1.5");
    assert.equal(card.fallbackText, "Daily cost report 2026-12-09");
    assert.deepEqual(card.body, facts.body);
    assert.deepEqual(given, facts, "the caller's object is not changed");
});

test("R11: the card's own version and fallbackText are kept", () => {
    const card = accepted(checkCard({ ...facts, version: "1.6", fallbackText: "Report (open in Teams)" }, "Report"));
    assert.equal(card.version, "1.6");
    assert.equal(card.fallbackText, "Report (open in Teams)");
    assert.equal(accepted(checkCard({ ...facts, version: "1.0" }, "x")).version, "1.0");
});

test("R3: a card that is not a JSON object is refused", () => {
    for (const card of ["{\"type\":\"AdaptiveCard\"}", [], null, 42, true]) {
        assert.match(refused(checkCard(card, "Report")), /"card" must be an Adaptive Card JSON object/, JSON.stringify(card));
    }
});

test("R4: a card whose type is not AdaptiveCard is refused, naming the type", () => {
    assert.match(refused(checkCard({ ...facts, type: "MessageCard" }, "Report")), /"type" must be "AdaptiveCard", not "MessageCard"/);
    assert.match(refused(checkCard({ body: [] }, "Report")), /"type" must be "AdaptiveCard"/);
});

test("R5: a version over 1.6, or not a major.minor string, is refused", () => {
    for (const version of ["1.7", "2.0", "1.10", "abc", "1", "1.5.1", 1.5, ""]) {
        assert.match(refused(checkCard({ ...facts, version }, "Report")), /up to "1\.6"/, String(version));
    }
});

test("R6: a body that is not an array is refused", () => {
    assert.match(refused(checkCard({ ...facts, body: {} }, "Report")), /"body" must be an array/);
    assert.ok("card" in checkCard({ type: "AdaptiveCard", actions: [] }, "Report"), "no body is allowed");
});

test("R7: a card over 80 KB as UTF-16 is refused with its size and the limit; one at the limit is sent", () => {
    // The filled card is the given card plus "version" and "fallbackText", and the text "R" counts too (as
    // summary); size the card's text to land exactly on the limit.
    const base = { type: "AdaptiveCard", version: "1.5", fallbackText: "R", body: [{ type: "TextBlock", text: "" }] };
    const room = MAX_CARD_BYTES / 2 - JSON.stringify(base).length - "R".length;
    const atLimit = { ...base, body: [{ type: "TextBlock", text: "a".repeat(room) }] };
    assert.equal((JSON.stringify(atLimit).length + "R".length) * 2, MAX_CARD_BYTES);
    assert.ok("card" in checkCard(atLimit, "R"));
    const over = { ...base, body: [{ type: "TextBlock", text: "a".repeat(room + 1) }] };
    const note = refused(checkCard(over, "R"));
    assert.match(note, new RegExp(`${MAX_CARD_BYTES + 2} bytes`));
    assert.match(note, new RegExp(`${MAX_CARD_BYTES}-byte limit`));
});

test("R7: the size counts the fallbackText filled in from text", () => {
    const base = { type: "AdaptiveCard", version: "1.5", body: [] };
    const long = "a".repeat(MAX_CARD_BYTES / 2);
    assert.match(refused(checkCard(base, long)), /limit/);
});

test("R7: the size counts the text sent as summary, even when the card has its own fallbackText", () => {
    const card = { type: "AdaptiveCard", version: "1.5", fallbackText: "Report", body: [] };
    assert.ok("card" in checkCard(card, "Report"));
    assert.match(refused(checkCard(card, "a".repeat(MAX_CARD_BYTES / 2))), /limit/);
});

test("R8: a card with a template expression left over is refused", () => {
    const card = { ...facts, body: [{ type: "TextBlock", text: "Hello ${name}" }] };
    assert.match(refused(checkCard(card, "Report")), /\$\{…\}/);
    assert.ok("card" in checkCard(facts, "Costs in ${currency}"), "text filled in as fallbackText is not a template");
});

test("the archive text is the message text plus the card's words, as incoming cards get", () => {
    const card = accepted(checkCard(facts, "Daily cost report 2026-12-09"));
    assert.equal(cardArchiveText("Daily cost report 2026-12-09", card as never), "Daily cost report 2026-12-09\n[Card: Daily cost report\nSpend: $1,240]");
    assert.equal(cardArchiveText("Empty", { type: "AdaptiveCard", body: [] } as never), "Empty");
});

test("every card recipe in SKILL.md passes the checks", () => {
    const skill = fs.readFileSync("skills/teams_bot/SKILL.md", "utf8");
    const section = skill.slice(skill.indexOf("## Send a card"), skill.indexOf("\n## ", skill.indexOf("## Send a card") + 1));
    const recipes = [...section.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    assert.equal(recipes.length, 4);
    const types = recipes.map((card) => JSON.stringify(card));
    assert.ok(types[0].includes('"FactSet"') && types[1].includes('"Table"') && types[2].includes('"Action.OpenUrl"'));
    assert.ok(types[3].includes('"Input.Text"') && types[3].includes('"Action.Submit"'));
    for (const card of recipes) {
        const checked = accepted(checkCard(card, "Recipe"));
        assert.equal(checked.version, "1.5");
        assert.match(cardArchiveText("Recipe", checked as never), /\[Card: /);
    }
});
