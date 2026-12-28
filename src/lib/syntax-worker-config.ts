// Prism otherwise installs a second listener expecting JSON from its own workers.
// This module must execute before the first grammar import.
Object.assign(globalThis, { Prism: { disableWorkerMessageHandler: true } });
