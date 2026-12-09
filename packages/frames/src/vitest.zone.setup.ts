/**
 * Prevents zone.js from patching `EventTarget` in frames test processes.
 * Browser telemetry loads zone.js, whose patch breaks Node's
 * `MessagePort.on('message')` listener and prevents workers from starting.
 * zone.js reads this flag when it loads. Its `Promise` and timer patches
 * remain enabled for tests that rely on them.
 */
(globalThis as { __Zone_disable_EventTarget?: boolean }).__Zone_disable_EventTarget = true;
