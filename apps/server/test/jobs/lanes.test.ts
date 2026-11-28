// Job lanes (SDK 0.22.0): an interactive job (a Forma sync a person waits for) does not wait behind a heap
// of bulk jobs (previews of a large upload), the bulk lane still moves meanwhile, and after a restart the
// jobs left running go back to their lanes.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { jobs } from "../../src/db/schema.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { JobQueue } from "../../src/jobs/queue.js";

let dataDir: string;
let handle: DbHandle;
let storage: LocalStorage;
let order: string[];

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "sk-lanes-"));
  handle = await openDb("memory://");
  storage = new LocalStorage(path.join(dataDir, "storage"));
});
afterAll(async () => {
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(async () => {
  order = [];
  await handle.db.delete(jobs);
});

function queueWith(bulkMs = 0) {
  const queue = new JobQueue(handle.db, storage, { pollMs: 10 });
  queue.register("version_preview", async (job) => {
    order.push(`bulk:${job.payload.n}`);
    if (bulkMs) await new Promise((r) => setTimeout(r, bulkMs));
  });
  queue.register(
    "autodesk_sync",
    async (job) => {
      order.push(`interactive:${job.payload.n}`);
    },
    { lane: "interactive" },
  );
  return queue;
}

describe("job lanes", () => {
  it("knows the lane of each kind: declared, core default, unknown", () => {
    const queue = queueWith();
    expect(queue.laneOf("autodesk_sync")).toBe("interactive");
    expect(queue.laneOf("ifc_index")).toBe("interactive");
    expect(queue.laneOf("version_preview")).toBe("bulk");
    expect(queue.laneOf("never_registered")).toBe("bulk");
  });

  it("runs an interactive job queued after 50 bulk jobs next", async () => {
    const queue = queueWith();
    for (let n = 0; n < 50; n++) await queue.enqueue("version_preview", { n });
    await queue.enqueue("autodesk_sync", { n: 0 });
    await queue.drain();
    expect(order[0]).toBe("interactive:0");
    expect(order).toHaveLength(51);
  });

  it("does not let a running bulk job hold an interactive one, and the bulk lane keeps moving", async () => {
    const queue = queueWith(40);
    for (let n = 0; n < 5; n++) await queue.enqueue("version_preview", { n });
    await queue.start();
    try {
      await vi.waitFor(() => expect(order).toContain("bulk:0"));
      // While a bulk job runs, interactive jobs keep arriving and start at once.
      for (let n = 0; n < 3; n++) {
        await queue.enqueue("autodesk_sync", { n });
        await vi.waitFor(() => expect(order).toContain(`interactive:${n}`), { timeout: 1000, interval: 5 });
      }
      const firstInteractive = order.indexOf("interactive:0");
      expect(order.slice(0, firstInteractive).filter((x) => x.startsWith("bulk")).length).toBeLessThanOrEqual(2);
      // Fairness: every bulk job still finishes.
      await vi.waitFor(() => expect(order.filter((x) => x.startsWith("bulk"))).toHaveLength(5), { timeout: 3000 });
    } finally {
      queue.stop();
    }
  });

  it("puts jobs left running by a stopped server back in their lanes on start", async () => {
    const [bulk] = await handle.db.insert(jobs).values({ kind: "version_preview", payload: { n: 1 }, status: "running" }).returning();
    const [interactive] = await handle.db.insert(jobs).values({ kind: "autodesk_sync", payload: { n: 1 }, status: "running" }).returning();
    const queue = queueWith();
    await queue.start();
    try {
      await vi.waitFor(async () => {
        const rows = await handle.db.select().from(jobs);
        expect(rows.every((r) => r.status === "done")).toBe(true);
      });
    } finally {
      queue.stop();
    }
    expect(order.sort()).toEqual(["bulk:1", "interactive:1"]);
    expect((await handle.db.select().from(jobs).where(eq(jobs.id, bulk!.id)))[0]!.attempts).toBe(1);
    expect((await handle.db.select().from(jobs).where(eq(jobs.id, interactive!.id)))[0]!.attempts).toBe(1);
  });
});
