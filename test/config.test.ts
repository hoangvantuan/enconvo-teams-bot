import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_FETCH_MESSAGES, configFrom } from "../src/lib/config.js";

/** The settings a 1.2.0 install has saved: no auto-fetch switch, no fetch_messages. */
const fromV120 = { app_id: "app", app_password: "secret", tenant_id: "tenant" };

test("a settings record saved by 1.2.0 reads as auto-fetch on, 50 messages", () => {
    const config = configFrom(fromV120);
    assert.equal(config.autoFetchGroupContext, true);
    assert.equal(config.fetchMessages, 50);
    assert.equal(config.requireMention, true);
});

test("the auto-fetch switch reads both checkbox shapes", () => {
    assert.equal(configFrom({ ...fromV120, auto_fetch_group_context: true }).autoFetchGroupContext, true);
    assert.equal(configFrom({ ...fromV120, auto_fetch_group_context: false }).autoFetchGroupContext, false);
    assert.equal(configFrom({ ...fromV120, auto_fetch_group_context: "false" }).autoFetchGroupContext, false);
    assert.equal(configFrom({ ...fromV120, auto_fetch_group_context: undefined }).autoFetchGroupContext, true);
});

test("fetch_messages is capped at 200", () => {
    assert.equal(configFrom({ ...fromV120, fetch_messages: 1000 }).fetchMessages, MAX_FETCH_MESSAGES);
    assert.equal(configFrom({ ...fromV120, fetch_messages: 201 }).fetchMessages, MAX_FETCH_MESSAGES);
    assert.equal(configFrom({ ...fromV120, fetch_messages: 200 }).fetchMessages, 200);
    assert.equal(configFrom({ ...fromV120, fetch_messages: 37 }).fetchMessages, 37);
    assert.equal(configFrom({ ...fromV120, fetch_messages: "12" }).fetchMessages, 12);
});

test("turning auto-fetch off leaves fetch_messages as it was", () => {
    const off = configFrom({ ...fromV120, auto_fetch_group_context: false, fetch_messages: 50 });
    assert.equal(off.autoFetchGroupContext, false);
    assert.equal(off.fetchMessages, 50);

    const offButBig = configFrom({ ...fromV120, auto_fetch_group_context: false, fetch_messages: 1000 });
    assert.equal(offButBig.autoFetchGroupContext, false);
    assert.equal(offButBig.fetchMessages, MAX_FETCH_MESSAGES);
});

test("an explicit 0 or a value that is not a number reads as no reads", () => {
    assert.equal(configFrom({ ...fromV120, fetch_messages: 0 }).fetchMessages, 0);
    assert.equal(configFrom({ ...fromV120, fetch_messages: 0 }).autoFetchGroupContext, true);
    assert.equal(configFrom({ ...fromV120, fetch_messages: -5 }).fetchMessages, 0);
    assert.equal(configFrom({ ...fromV120, fetch_messages: "abc" }).fetchMessages, 0);
});

// Guard: the switch is independent of the number, so a config with one and not the other stays readable.
test("the switch and the number do not depend on each other", () => {
    const config = configFrom({ auto_fetch_group_context: true });
    assert.equal(config.fetchMessages, 50);
    assert.equal(config.autoFetchGroupContext, true);
    assert.deepEqual(config.allowedUsers, []);
});
