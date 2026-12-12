/**
 * Score pilot answers with the real providers.
 *   npm run score -- --all            score every item that has no score for the current engine
 *   npm run score -- --item <id>      score one item
 *   npm run score -- --all --force    rerun every provider, ignoring cached step results
 */
import { parseArgs } from "node:util";
import { engineVersions } from "../modules/assessment/pipeline.js";
import { boot, fail } from "./common.js";

const { values } = parseArgs({
  options: {
    all: { type: "boolean", default: false },
    item: { type: "string" },
    force: { type: "boolean", default: false },
    concurrency: { type: "string", default: "2" },
  },
});

const { c, pipeline } = await boot();
const deps = await pipeline();
const { engineVersion } = engineVersions(deps);
console.log(`engine: ${engineVersion}`);

const items = values.item
  ? [await c.store.getItem(values.item)].filter((i) => !!i)
  : values.all
    ? await c.store.listItems()
    : fail("pass --all or --item <id>");
if (items.length === 0) fail("no matching items");

const todo = [];
for (const item of items) {
  if (!values.force && (await c.store.getScore(engineVersion, item.id))?.status === "done") continue;
  todo.push(item);
}
console.log(`${todo.length} of ${items.length} to score`);

let done = 0;
let failed = 0;
const limit = Math.max(1, Number(values.concurrency));
const queue = [...todo];
await Promise.all(
  Array.from({ length: limit }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const s = await c.pilot.scoreItem(item.id, { force: values.force });
      if (s.status === "done") {
        done++;
        const b = (k: "fc" | "lr" | "gra" | "pron") => s.criteria[k]?.band ?? "-";
        console.log(
          `✓ ${item.id}  fc ${b("fc")}  lr ${b("lr")}  gra ${b("gra")}  pron ${b("pron")}  ${s.flags.join(" ")}`,
        );
      } else {
        failed++;
        console.log(`✗ ${item.id}  ${s.failure?.step}: ${s.failure?.message}`);
        if (s.flags.includes("config_error")) fail(s.failure?.message ?? "configuration error");
      }
    }
  }),
);
console.log(`scored ${done}, failed ${failed}`);
process.exit(failed ? 2 : 0);
