import assert from "node:assert/strict";
import {
  TerminalKeyRepeatController,
  isRepeatableKeyEvent,
} from "../src/lib/keyRepeat.ts";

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
    now: () => this.nowMs,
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

// 1. Holding 'h' on macOS / blocked webview repeats continuously until keyup
{
  const clock = new FakeClock();
  const sent = [];
  const ctrl = new TerminalKeyRepeatController({
    isMac: true,
    initialDelayMs: 420,
    repeatIntervalMs: 38,
    onRepeat: (p) => sent.push(p),
    timers: clock.api,
  });

  ctrl.handleKeyDown({ key: "h", code: "KeyH", repeat: false });
  ctrl.noteTerminalData("h");
  clock.advanceBy(419);
  assert.equal(sent.length, 0, "should not repeat before initial delay");

  clock.advanceBy(1);
  assert.deepEqual(sent, ["h"], "first repeat should fire at 420ms");

  clock.advanceBy(38 * 4);
  assert.deepEqual(sent, ["h", "h", "h", "h", "h"]);

  ctrl.handleKeyUp({ key: "h", code: "KeyH" });
  clock.advanceBy(500);
  assert.equal(sent.length, 5, "should stop immediately on keyup");
  ctrl.dispose();
}

// 2. Native ev.repeat === true cancels synthetic repeat -> zero duplicates
{
  const clock = new FakeClock();
  const sent = [];
  const ctrl = new TerminalKeyRepeatController({
    isMac: false,
    initialDelayMs: 420,
    repeatIntervalMs: 38,
    onRepeat: (p) => sent.push(p),
    timers: clock.api,
  });

  ctrl.handleKeyDown({ key: "h", code: "KeyH", repeat: false });
  clock.advanceBy(300);
  ctrl.handleKeyDown({ key: "h", code: "KeyH", repeat: true });
  clock.advanceBy(1000);
  assert.equal(sent.length, 0, "native OS repeat must cancel software fallback");
  ctrl.handleKeyUp({ key: "h", code: "KeyH" });
  ctrl.dispose();
}

// 3. IME composition and keyCode 229 never arm or emit synthetic repeats
{
  const clock = new FakeClock();
  const sent = [];
  const ctrl = new TerminalKeyRepeatController({
    isMac: true,
    initialDelayMs: 400,
    repeatIntervalMs: 40,
    onRepeat: (p) => sent.push(p),
    timers: clock.api,
  });

  ctrl.handleKeyDown({ key: "h", code: "KeyH", isComposing: true });
  ctrl.handleKeyDown({ key: "Process", code: "KeyH", keyCode: 229 });
  clock.advanceBy(1000);
  assert.equal(sent.length, 0);

  ctrl.handleCompositionStart();
  ctrl.handleKeyDown({ key: "a", code: "KeyA", repeat: false });
  clock.advanceBy(1000);
  assert.equal(sent.length, 0);
  ctrl.handleCompositionEnd();

  ctrl.handleKeyDown({ key: "a", code: "KeyA", repeat: false });
  clock.advanceBy(400);
  assert.deepEqual(sent, ["a"]);
  ctrl.dispose();
}

// 4. Modifier shortcuts never arm synthetic repeats
{
  const clock = new FakeClock();
  const sent = [];
  const ctrl = new TerminalKeyRepeatController({
    isMac: true,
    initialDelayMs: 400,
    repeatIntervalMs: 40,
    onRepeat: (p) => sent.push(p),
    timers: clock.api,
  });

  assert.equal(
    isRepeatableKeyEvent({ key: "c", code: "KeyC", ctrlKey: true }),
    false
  );
  assert.equal(
    isRepeatableKeyEvent({ key: "k", code: "KeyK", metaKey: true }),
    false
  );
  assert.equal(
    isRepeatableKeyEvent({ key: "b", code: "KeyB", altKey: true }),
    false
  );

  ctrl.handleKeyDown({ key: "c", code: "KeyC", ctrlKey: true });
  ctrl.handleKeyDown({ key: "k", code: "KeyK", metaKey: true });
  ctrl.handleKeyDown({ key: "b", code: "KeyB", altKey: true });
  clock.advanceBy(1000);
  assert.equal(sent.length, 0);
  ctrl.dispose();
}

// 5. ArrowUp correlates exact xterm emitted sequence (application cursor mode \x1bOA)
{
  const clock = new FakeClock();
  const sent = [];
  const ctrl = new TerminalKeyRepeatController({
    isMac: true,
    initialDelayMs: 420,
    repeatIntervalMs: 40,
    onRepeat: (p) => sent.push(p),
    timers: clock.api,
  });

  ctrl.handleKeyDown({ key: "ArrowUp", code: "ArrowUp", repeat: false });
  clock.advanceBy(2);
  ctrl.noteTerminalData("\x1bOA");
  clock.advanceBy(418);
  assert.deepEqual(sent, ["\x1bOA"]);
  clock.advanceBy(40);
  assert.deepEqual(sent, ["\x1bOA", "\x1bOA"]);
  ctrl.dispose();
}

// 6. Shift+H cancels when Shift is released before KeyH
{
  const clock = new FakeClock();
  const sent = [];
  const ctrl = new TerminalKeyRepeatController({
    isMac: true,
    initialDelayMs: 400,
    repeatIntervalMs: 40,
    onRepeat: (p) => sent.push(p),
    timers: clock.api,
  });

  ctrl.handleKeyDown({ key: "H", code: "KeyH", shiftKey: true, repeat: false });
  clock.advanceBy(400);
  assert.deepEqual(sent, ["H"]);
  ctrl.handleKeyUp({ key: "Shift", code: "ShiftLeft" });
  clock.advanceBy(500);
  assert.deepEqual(sent, ["H"], "must stop repeating once Shift is released");
  ctrl.dispose();
}

// 7. Focus loss (canContinue() === false) cancels immediately without stuck repeats
{
  const clock = new FakeClock();
  const sent = [];
  let focused = true;
  const ctrl = new TerminalKeyRepeatController({
    isMac: true,
    initialDelayMs: 400,
    repeatIntervalMs: 40,
    canContinue: () => focused,
    onRepeat: (p) => sent.push(p),
    timers: clock.api,
  });

  ctrl.handleKeyDown({ key: "j", code: "KeyJ", repeat: false });
  clock.advanceBy(400);
  assert.deepEqual(sent, ["j"]);
  focused = false;
  clock.advanceBy(500);
  assert.deepEqual(sent, ["j"], "must abort repeat ticks if focus/visibility lost");
  ctrl.dispose();
}

console.log("All TerminalKeyRepeatController unit tests passed (7/7 scenarios).");
