import type { IAdaptiveCard } from "@microsoft/teams.cards";
import { attachmentText } from "./teams.js";

/** The attachment content type of an Adaptive Card. */
export const ADAPTIVE_CARD = "application/vnd.microsoft.card.adaptive";

/** The newest card schema Teams renders for bots, on desktop and mobile. */
const MAX_VERSION = { major: 1, minor: 6 };
/** Set when the card names no version. */
const DEFAULT_VERSION = "1.5";
/** Microsoft advises staying under 80 KB per message (UTF-16); Teams refuses about 100 KB with HTTP 413. */
export const MAX_CARD_BYTES = 80 * 1024;

/**
 * Cheap structural checks of an Adaptive Card an agent wants to send, in order: a JSON object, `type`
 * "AdaptiveCard", `version` (when present) a "major.minor" string up to 1.6, `body` (when present) an
 * array, at most 80 KB as UTF-16 once filled in (plus `text`, which also goes as `summary`), no `${…}`
 * left from a template in the card as given. Answers a copy with `version` ("1.5" when missing) and
 * `fallbackText` (`text` when missing) filled in, or a `note` saying what is wrong. Never changes the
 * caller's object. Teams stays the final judge.
 */
export function checkCard(card: unknown, text: string): { card: IAdaptiveCard } | { note: string } {
    if (!card || typeof card !== "object" || Array.isArray(card)) {
        return { note: 'Nothing was sent: "card" must be an Adaptive Card JSON object ({"type": "AdaptiveCard", "body": [...]}), not a string, an array or null.' };
    }
    const given = card as Record<string, unknown>;
    if (given.type !== "AdaptiveCard") {
        return { note: `Nothing was sent: the card's "type" must be "AdaptiveCard", not ${JSON.stringify(given.type ?? null)}.` };
    }
    if (given.version !== undefined) {
        const match = typeof given.version === "string" ? /^(\d+)\.(\d+)$/.exec(given.version) : null;
        const major = match ? Number(match[1]) : NaN;
        const minor = match ? Number(match[2]) : NaN;
        if (!match || major > MAX_VERSION.major || (major === MAX_VERSION.major && minor > MAX_VERSION.minor)) {
            return {
                note: `Nothing was sent: the card's "version" is ${JSON.stringify(given.version)}; Teams supports Adaptive Cards up to "1.6". Use "1.5" (or leave "version" out).`,
            };
        }
    }
    if (given.body !== undefined && !Array.isArray(given.body)) {
        return { note: 'Nothing was sent: the card\'s "body" must be an array of elements ([{"type": "TextBlock", "text": "..."}]).' };
    }
    const filled = {
        ...given,
        version: given.version ?? DEFAULT_VERSION,
        fallbackText: given.fallbackText ?? text,
    } as unknown as IAdaptiveCard;
    // `text` goes into the same activity as its `summary`, so it counts toward the message size too.
    const bytes = (JSON.stringify(filled).length + text.length) * 2;
    if (bytes > MAX_CARD_BYTES) {
        return {
            note: `Nothing was sent: the card and text are ${bytes} bytes (UTF-16), over the ${MAX_CARD_BYTES}-byte limit for one Teams message. A card cannot be split: shorten it, or send several cards.`,
        };
    }
    if (JSON.stringify(given).includes("${")) {
        return { note: "Nothing was sent: the card still contains a template expression (${…}). Fill in the values before sending." };
    }
    return { card: filled };
}

/** What the archive keeps for a sent card: the message text, then the card's own words as `[Card: …]` (as incoming cards get). */
export function cardArchiveText(text: string, card: IAdaptiveCard): string {
    const words = attachmentText({ contentType: ADAPTIVE_CARD, content: card });
    return words ? `${text}\n${words}` : text;
}

/** The buttons whose press runs an agent turn; a single-use card loses them once used. */
const PRESS_TYPES = new Set(["Action.Submit", "Action.Execute"]);

function isPress(node: unknown): boolean {
    return Boolean(node) && typeof node === "object" && PRESS_TYPES.has(String((node as { type?: unknown }).type));
}

/** Whether the card has an Action.Submit or Action.Execute button or tap target anywhere (show-card cards included). */
export function hasPressAction(node: unknown): boolean {
    if (isPress(node)) return true;
    if (!node || typeof node !== "object") return false;
    return Object.values(node).some(hasPressAction);
}

/** A copy of `node` without Submit/Execute buttons and tap targets, and without the action sets that leaves empty. */
function withoutPresses(node: unknown): unknown {
    if (Array.isArray(node)) {
        return node
            .filter((item) => !isPress(item))
            .map(withoutPresses)
            .filter((item) => !((item as { type?: unknown })?.type === "ActionSet" && !((item as { actions?: unknown[] }).actions ?? []).length));
    }
    if (!node || typeof node !== "object") return node;
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
        if (isPress(value)) continue;
        const kept = withoutPresses(value);
        // A card's own `actions` list left empty goes; an ActionSet left empty is dropped by its parent list.
        if (key === "actions" && Array.isArray(kept) && !kept.length && (node as { type?: unknown }).type !== "ActionSet") continue;
        copy[key] = kept;
    }
    return copy;
}

/**
 * A used single-use card as Teams shows it afterwards: the same card without its Action.Submit and
 * Action.Execute buttons and tap targets (other buttons, such as Action.OpenUrl, stay), with a subtle line
 * saying who handled it and when. The time uses the card's `{{DATE()}}`/`{{TIME()}}` functions, so each
 * reader sees it in their own time zone. Never changes the given card.
 */
export function handledCard(card: IAdaptiveCard, name: string, at: Date): IAdaptiveCard {
    const copy = withoutPresses(card) as Record<string, unknown>;
    const time = at.toISOString().replace(/\.\d{3}Z$/, "Z");
    const line = { type: "TextBlock", text: `Handled by ${name} on {{DATE(${time},SHORT)}} at {{TIME(${time})}}`, isSubtle: true, wrap: true };
    copy.body = [...(Array.isArray(copy.body) ? copy.body : []), line];
    return copy as unknown as IAdaptiveCard;
}
