import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ERROR_MAX_CHARS, EVENTS_MAX_BYTES, getEventsFile, recordEvent, setEventsFile, shortError } from "../src/lib/events.js";
import { reactionEvent } from "../src/lib/server.js";

function tempFile(t: { after(fn: () => void): void }): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teams-events-"));
    const file = path.join(dir, "events.jsonl");
    setEventsFile(file);
    t.after(() => {
        setEventsFile(undefined);
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return file;
}

test("recordEvent appends one JSON line with the time it was written", (t) => {
    const file = tempFile(t);
    recordEvent({ type: "command", conversation: "c", kind: "personal", name: "help", ok: true, ms_total: 3 });
    recordEvent({ type: "command", conversation: "c", kind: "personal", name: "new", ok: true, ms_total: 1 });
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[1].name, "new");
    assert.ok(!Number.isNaN(Date.parse(lines[0].at)));
});

test("a file past the size limit moves aside and a new one starts", (t) => {
    const file = tempFile(t);
    fs.writeFileSync(file, "");
    fs.truncateSync(file, EVENTS_MAX_BYTES + 1);
    recordEvent({ type: "command", conversation: "c", kind: "personal", name: "help", ok: true, ms_total: 1 });
    assert.equal(fs.statSync(`${file}.1`).size, EVENTS_MAX_BYTES + 1);
    assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 1);
});

test("a write that fails never throws into the bot", (t) => {
    const file = tempFile(t);
    fs.mkdirSync(file); // a directory where the file should be
    assert.doesNotThrow(() => recordEvent({ type: "command", conversation: "c", kind: "personal", name: "help", ok: true, ms_total: 1 }));
});

test("reactionEvent names the reacted message, what changed and who did it", () => {
    const event = reactionEvent({
        type: "messageReaction",
        replyToId: "1764820000000",
        serviceUrl: "https://smba.trafficmanager.net/emea/",
        from: { id: "29:x", aadObjectId: "U-AN", name: "An" },
        conversation: { id: "19:group@thread.v2", conversationType: "groupChat" },
        reactionsAdded: [{ type: "like" }],
    });
    assert.deepEqual(event, {
        type: "reaction",
        conversation: "19:group@thread.v2",
        kind: "groupChat",
        message_activity_id: "1764820000000",
        added: ["like"],
        removed: [],
        user_id: "u-an",
    });
});

test("a thunk that throws while building the event never throws into the bot", (t) => {
    const file = tempFile(t);
    assert.doesNotThrow(() =>
        recordEvent(() => {
            throw new Error("bad field");
        }),
    );
    assert.equal(fs.existsSync(file), false);
});

test("an error message is cut short before it is written", () => {
    const long = "x".repeat(1000);
    assert.equal(shortError(new Error(long)).length, ERROR_MAX_CHARS + 1);
    assert.equal(shortError("short"), "short");
});

test("without setEventsFile a test writes nothing to the real data folder", () => {
    setEventsFile(undefined);
    const before = fs.existsSync(getEventsFile());
    recordEvent({ type: "command", conversation: "c", kind: "personal", name: "help", ok: true, ms_total: 1 });
    assert.equal(fs.existsSync(getEventsFile()), before);
});
