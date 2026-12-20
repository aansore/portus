import assert from "node:assert/strict";
import {
  VIRTUAL_KEY_SEQUENCES,
  VirtualKeyTouchController,
  getArrowDirection,
  getVirtualKeyAriaLabel,
} from "../src/lib/virtualKeyTouch.ts";
import { removeSessionFromWorkspaceState } from "../src/lib/terminalTabs.ts";

class FakeClock {
  nowMs = 1000;
  nextId = 1;
  timers = new Map();

  api = {
    setTimeout: (fn, ms) => {
      const id = this.nextId++;
      this.timers.set(id, { fn, at: this.nowMs + ms, every: null });
      return id;
    },
    clearTimeout: (id) => {
      this.timers.delete(id);
    },
    setInterval: (fn, ms) => {
      const id = this.nextId++;
      this.timers.set(id, { fn, at: this.nowMs + ms, every: ms });
      return id;
    },
    clearInterval: (id) => {
      this.timers.delete(id);
    },
  };

  advanceBy(ms) {
    const target = this.nowMs + ms;
    while (true) {
      let nextEntry = null;
      let nextId = null;
      for (const [id, entry] of this.timers.entries()) {
        if (entry.at <= target && (!nextEntry || entry.at < nextEntry.at)) {
          nextEntry = entry;
          nextId = id;
        }
      }
      if (!nextEntry || nextId === null) {
        this.nowMs = target;
        break;
      }
      this.nowMs = nextEntry.at;
      if (nextEntry.every !== null) {
        nextEntry.at += nextEntry.every;
      } else {
        this.timers.delete(nextId);
      }
      nextEntry.fn();
    }
  }
}

// 1. Short touch tap sends key once on touchend
{
  const clock = new FakeClock();
  const events = [];
  const pressedHistory = [];
  const ctrl = new VirtualKeyTouchController({
    timers: clock.api,
    onSendKey: (label, applySticky) => events.push({ kind: "repeat", label, applySticky }),
    onTapKey: (label) => events.push({ kind: "tap", label }),
    onPressedChange: (label) => pressedHistory.push(label),
  });

  ctrl.handleTouchStart({
    identifier: 1,
    label: "Up",
    clientX: 100,
    clientY: 10,
    scrollLeft: 0,
    repeatable: true,
  });
  clock.advanceBy(120);
  ctrl.handleTouchEnd({ identifier: 1 });

  assert.deepEqual(events, [{ kind: "tap", label: "Up" }]);
  assert.deepEqual(pressedHistory, ["Up", null]);
  ctrl.dispose();
}

// 2. Long press on arrow key repeats every 65ms after 380ms and never double-fires on touchend
{
  const clock = new FakeClock();
  const events = [];
  const ctrl = new VirtualKeyTouchController({
    initialDelayMs: 380,
    repeatIntervalMs: 65,
    timers: clock.api,
    onSendKey: (label, applySticky) => events.push({ kind: "repeat", label, applySticky }),
    onTapKey: (label) => events.push({ kind: "tap", label }),
  });

  ctrl.handleTouchStart({
    identifier: 2,
    label: "Left",
    clientX: 50,
    clientY: 10,
    scrollLeft: 0,
    repeatable: true,
  });
  clock.advanceBy(379);
  assert.equal(events.length, 0);

  clock.advanceBy(1);
  assert.deepEqual(events, [{ kind: "repeat", label: "Left", applySticky: true }]);

  clock.advanceBy(65 * 3);
  assert.equal(events.length, 4);
  assert.equal(events[3].applySticky, false);

  ctrl.handleTouchEnd({ identifier: 2 });
  clock.advanceBy(300);
  assert.equal(events.length, 4, "no extra tap or repeat after touchend");
  ctrl.dispose();
}

// 3. Horizontal drag > 8px scrolls strip and suppresses tap/repeat
{
  const clock = new FakeClock();
  const events = [];
  const ctrl = new VirtualKeyTouchController({
    dragThresholdPx: 8,
    timers: clock.api,
    onSendKey: (label) => events.push({ kind: "repeat", label }),
    onTapKey: (label) => events.push({ kind: "tap", label }),
  });

  ctrl.handleTouchStart({
    identifier: 3,
    label: "Right",
    clientX: 100,
    clientY: 20,
    scrollLeft: 40,
    repeatable: true,
  });
  assert.equal(
    ctrl.handleTouchMove({ identifier: 3, clientX: 95, clientY: 20 }),
    null,
    "small jitter under threshold must not start drag"
  );
  const scrolled = ctrl.handleTouchMove({ identifier: 3, clientX: 70, clientY: 20 });
  assert.deepEqual(scrolled, { scrollLeft: 70 });

  clock.advanceBy(600);
  ctrl.handleTouchEnd({ identifier: 3 });
  assert.equal(events.length, 0, "drag must cancel both repeat and tap");
  ctrl.dispose();
}

// 4. touchcancel halts active hold repeat cleanly
{
  const clock = new FakeClock();
  const events = [];
  const ctrl = new VirtualKeyTouchController({
    initialDelayMs: 380,
    repeatIntervalMs: 65,
    timers: clock.api,
    onSendKey: (label) => events.push({ kind: "repeat", label }),
    onTapKey: (label) => events.push({ kind: "tap", label }),
  });

  ctrl.handleTouchStart({
    identifier: 4,
    label: "Down",
    clientX: 10,
    clientY: 10,
    scrollLeft: 0,
    repeatable: true,
  });
  clock.advanceBy(445);
  assert.equal(events.length, 2);

  ctrl.handleTouchEnd({ identifier: 4, cancelled: true });
  clock.advanceBy(400);
  assert.equal(events.length, 2);
  ctrl.dispose();
}

// 5. Canonical and Unicode arrow mappings
{
  assert.equal(VIRTUAL_KEY_SEQUENCES.Up, "\x1b[A");
  assert.equal(VIRTUAL_KEY_SEQUENCES.Down, "\x1b[B");
  assert.equal(VIRTUAL_KEY_SEQUENCES.Right, "\x1b[C");
  assert.equal(VIRTUAL_KEY_SEQUENCES.Left, "\x1b[D");
  assert.equal(VIRTUAL_KEY_SEQUENCES["↑"], "\x1b[A");
  assert.equal(VIRTUAL_KEY_SEQUENCES["↓"], "\x1b[B");
  assert.equal(VIRTUAL_KEY_SEQUENCES["→"], "\x1b[C");
  assert.equal(VIRTUAL_KEY_SEQUENCES["←"], "\x1b[D");

  assert.equal(getArrowDirection("Up"), "up");
  assert.equal(getArrowDirection("↑"), "up");
  assert.equal(getArrowDirection("Down"), "down");
  assert.equal(getArrowDirection("↓"), "down");
  assert.equal(getArrowDirection("Left"), "left");
  assert.equal(getArrowDirection("←"), "left");
  assert.equal(getArrowDirection("Right"), "right");
  assert.equal(getArrowDirection("→"), "right");
  assert.equal(getArrowDirection("Esc"), null);
  assert.equal(getVirtualKeyAriaLabel("Up"), "Up Arrow");
  assert.equal(getVirtualKeyAriaLabel("Tab"), "Tab");
}

// 6. Auto-close single-pane tab selects neighbor or null cleanly & is idempotent
{
  const sessions = {
    s1: { sessionId: "s1", status: "connected" },
    s2: { sessionId: "s2", status: "connected" },
  };
  const tabs = [
    { id: "t1", title: "Host 1", focusedPaneId: "p1", root: { type: "leaf", paneId: "p1", sessionId: "s1" } },
    { id: "t2", title: "Host 2", focusedPaneId: "p2", root: { type: "leaf", paneId: "p2", sessionId: "s2" } },
  ];

  const r1 = removeSessionFromWorkspaceState(tabs, "t2", sessions, ["s1", "s2"], "s2");
  assert.equal(r1.changed, true);
  assert.equal(r1.tabs.length, 1);
  assert.equal(r1.activeTabId, "t1");
  assert.deepEqual(Object.keys(r1.sessions), ["s1"]);
  assert.deepEqual(r1.broadcastSessionIds, ["s1"]);

  // Idempotent on repeat event
  const rDup = removeSessionFromWorkspaceState(
    r1.tabs,
    r1.activeTabId,
    r1.sessions,
    r1.broadcastSessionIds,
    "s2"
  );
  assert.equal(rDup.changed, false);

  const rLast = removeSessionFromWorkspaceState(
    r1.tabs,
    r1.activeTabId,
    r1.sessions,
    r1.broadcastSessionIds,
    "s1"
  );
  assert.equal(rLast.changed, true);
  assert.equal(rLast.tabs.length, 0);
  assert.equal(rLast.activeTabId, null);
  assert.deepEqual(rLast.sessions, {});
  assert.deepEqual(rLast.broadcastSessionIds, []);
}

// 7. Auto-close inside split pane promotes sibling and updates focusedPaneId
{
  const sessions = {
    sA: { sessionId: "sA", status: "connected" },
    sB: { sessionId: "sB", status: "connected" },
  };
  const tabs = [
    {
      id: "tSplit",
      title: "Split Tab",
      focusedPaneId: "pB",
      root: {
        type: "split",
        id: "sp1",
        direction: "horizontal",
        ratio: 0.5,
        first: { type: "leaf", paneId: "pA", sessionId: "sA" },
        second: { type: "leaf", paneId: "pB", sessionId: "sB" },
      },
    },
  ];

  const res = removeSessionFromWorkspaceState(tabs, "tSplit", sessions, ["sA", "sB"], "sB");
  assert.equal(res.changed, true);
  assert.equal(res.tabs.length, 1);
  assert.equal(res.activeTabId, "tSplit");
  assert.deepEqual(res.tabs[0].root, { type: "leaf", paneId: "pA", sessionId: "sA" });
  assert.equal(res.tabs[0].focusedPaneId, "pA");
  assert.deepEqual(Object.keys(res.sessions), ["sA"]);
  assert.deepEqual(res.broadcastSessionIds, ["sA"]);
}

console.log("All terminal UX unit tests passed (7/7 scenarios).");
