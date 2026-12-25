import { configure } from "@testing-library/react";

// `findBy` and `waitFor` give up after 1 s by default, and Vitest fails a
// test after 5 s. Both failed passing tests while other builds had the CPU.
// A passing test waits no longer than before; `testTimeout` in
// vitest.dom.config.ts leaves room for a few of these waits.
configure({ asyncUtilTimeout: 5_000 });
