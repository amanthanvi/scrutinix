import { availableParallelism } from "node:os";

/**
 * Vitest starts one process per spare core by default. Past six, these suites
 * don't finish sooner and each extra process holds about 200 MB, so an
 * 18-core machine peaked at 3.7 GB for a six-second run. Small machines keep
 * Vitest's own default of one fewer than their cores.
 */
export const maxWorkers = Math.min(6, Math.max(1, availableParallelism() - 1));
