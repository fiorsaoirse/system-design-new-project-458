import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pool, tx, call, nodes, requireValue, integer, uuid, readSystem } from "./common.ts";
import type { PoolClient } from "pg";
import type { Snapshot } from "./shard.ts";

export type Transfer = {
  id: string;
  city: number;
  source: string;
  target: string;
  old_version: number;
  stage: string;
  snapshot: Snapshot | null;
};
export type Lease = { generation: number; owner: string };

// Аренда даёт право менять карту. Срок задаёт controller.leaseMs, продления нет:
// перенос обязан уложиться в одну аренду.
export async function acquire(owner: string, ttlMs = leaseMs()): Promise<Lease> {
  const { rows } = await pool.query(
    "UPDATE controller SET generation=generation+1, owner=$1, expires_at=clock_timestamp()+$2*interval '1 millisecond' WHERE id=1 AND expires_at < clock_timestamp() RETURNING generation, owner",
    [owner, integer(ttlMs)],
  );
  requireValue(rows[0], "controller lease is still held");
  return rows[0];
}
function leaseMs(): number {
  return Number(process.env.LEASE_MS ?? readSystem().controller.leaseMs);
}
async function leased<T>(lease: Lease, operation: (db: PoolClient) => Promise<T>): Promise<T> {
  return tx(async (db) => {
    const { rows } = await db.query("SELECT * FROM controller WHERE id=1 FOR UPDATE");
    requireValue(
      rows[0].generation === lease.generation && rows[0].owner === lease.owner,
      "stale controller",
    );
    const valid = await db.query(
      "SELECT expires_at > clock_timestamp() AS valid FROM controller WHERE id=1",
    );
    requireValue(valid.rows[0].valid, "controller lease expired");
    return operation(db);
  });
}
export async function release(lease: Lease): Promise<void> {
  await pool.query(
    "UPDATE controller SET expires_at='-infinity' WHERE id=1 AND generation=$1 AND owner=$2",
    [lease.generation, lease.owner],
  );
}
export async function begin(
  city: number,
  target: string,
  lease: Lease,
  id = randomUUID(),
): Promise<Transfer> {
  requireValue(nodes[target], "unknown target", 400);
  return leased(lease, async (db) => {
    const { rows } = await db.query("SELECT * FROM placements WHERE city=$1 FOR UPDATE", [
      integer(city),
    ]);
    requireValue(rows[0] && rows[0].node !== target, "source and target must differ");
    return (
      await db.query(
        "INSERT INTO transfers (id,city,source,target,old_version,stage) VALUES ($1,$2,$3,$4,$5,'intent') RETURNING *",
        [uuid(id), city, rows[0].node, target, rows[0].version],
      )
    ).rows[0];
  });
}
export async function readTransfer(id: string): Promise<Transfer> {
  const { rows } = await pool.query("SELECT * FROM transfers WHERE id=$1", [uuid(id)]);
  requireValue(rows[0], "transfer not found", 404);
  return rows[0];
}
function send(transfer: Transfer, generation: number, node: string, action: string, extra = {}) {
  return call(
    `${nodes[node]}/control/${action}`,
    "POST",
    { city: transfer.city, id: transfer.id, generation, ...extra },
    {},
    60_000,
  );
}
// Продолжает перенос с сохранённого этапа. STOP_AFTER останавливает процесс
// после названного этапа, так опыт воспроизводит отказ контроллера.
export async function resume(id: string, lease: Lease, stopAfter?: string): Promise<Transfer> {
  let transfer = await readTransfer(id);
  await leased(lease, async () => undefined);
  for (const node of [transfer.source, transfer.target])
    await send(transfer, lease.generation, node, "fence");
  const advance = async (stage: string, extra = "", snapshot?: Snapshot) => {
    await leased(lease, async (db) => {
      const result = await db.query(
        `UPDATE transfers SET stage=$3, snapshot=COALESCE($4::jsonb, snapshot)${extra} WHERE id=$1 AND stage=$2`,
        [id, transfer.stage, stage, snapshot ? JSON.stringify(snapshot) : null],
      );
      requireValue(result.rowCount === 1, "transfer stage changed");
    });
    transfer = await readTransfer(id);
    if (stage === stopAfter) throw new Error(`controller stopped after ${stage}; resume ${id}`);
  };
  if (transfer.stage === "intent") {
    const snapshot = (await send(transfer, lease.generation, transfer.source, "freeze", {
      version: transfer.old_version,
    })) as unknown as Snapshot;
    await advance("frozen", ", frozen_at=clock_timestamp()", snapshot);
  }
  if (transfer.stage === "frozen") {
    await send(transfer, lease.generation, transfer.target, "install", {
      version: transfer.old_version + 1,
      snapshot: transfer.snapshot,
    });
    await advance("copied");
  }
  if (transfer.stage === "copied") {
    await leased(lease, async (db) => {
      const result = await db.query(
        "UPDATE placements SET node=$4, version=version+1 WHERE city=$1 AND node=$2 AND version=$3",
        [transfer.city, transfer.source, transfer.old_version, transfer.target],
      );
      requireValue(result.rowCount === 1, "placement changed");
      await db.query("UPDATE transfers SET stage='published' WHERE id=$1", [id]);
    });
    transfer = await readTransfer(id);
    if (stopAfter === "published")
      throw new Error(`controller stopped after published; resume ${id}`);
  }
  if (transfer.stage === "published") {
    await send(transfer, lease.generation, transfer.target, "open");
    await advance("done", ", opened_at=clock_timestamp()");
  }
  return transfer;
}
// Сводка без снимка: этап и время, в течение которого город не принимал запись.
export async function summary(id: string): Promise<Record<string, unknown>> {
  const { rows } = await pool.query(
    `SELECT id, city, source, target, stage,
            jsonb_array_length(snapshot->'bookings') AS bookings,
            round(extract(epoch FROM opened_at - frozen_at) * 1000)::int AS frozen_ms
     FROM transfers WHERE id=$1`,
    [uuid(id)],
  );
  return rows[0];
}
// Повторяет установку снимка от имени контроллера с поколением generation.
// Так опыт доставляет позднюю команду прежнего контроллера.
export async function replayInstall(id: string, generation: number): Promise<unknown> {
  const transfer = await readTransfer(id);
  return send(transfer, integer(generation), transfer.target, "install", {
    version: transfer.old_version + 1,
    snapshot: transfer.snapshot,
  });
}
// Приводит карту к config/placement.json переносами по одному городу.
export async function rebalance(lease: Lease): Promise<Record<string, unknown>[]> {
  const wanted: Record<string, string> = JSON.parse(
    readFileSync(new URL("../config/placement.json", import.meta.url), "utf8"),
  );
  const done = [];
  const { rows } = await pool.query("SELECT * FROM placements ORDER BY city");
  for (const row of rows) {
    const target = wanted[String(row.city)];
    requireValue(target && nodes[target], `config/placement.json: no node for city ${row.city}`, 400);
    if (target === row.node) continue;
    const transfer = await begin(row.city, target, lease);
    await resume(transfer.id, lease);
    done.push(await summary(transfer.id));
  }
  return done;
}

if (import.meta.main) {
  const [command, value, extra] = process.argv.slice(2);
  try {
    if (command === "replay-install") {
      // Опыт печатает ответ узла как есть. Отказ узла здесь ожидаемый исход.
      try {
        console.log(`200 ${JSON.stringify(await replayInstall(value, Number(extra)))}`);
      } catch (error) {
        const status = (error as { status?: number }).status ?? "error";
        console.log(`${status} ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      const lease = await acquire(randomUUID());
      console.error(`controller generation ${lease.generation}`);
      try {
        if (command === "rebalance") {
          console.log(JSON.stringify(await rebalance(lease), null, 2));
        } else {
          const transfer =
            command === "start"
              ? await begin(Number(value), extra, lease)
              : await readTransfer(value);
          console.error(`transfer ${transfer.id}`);
          await resume(transfer.id, lease, process.env.STOP_AFTER || undefined);
          console.log(JSON.stringify(await summary(transfer.id), null, 2));
        }
      } finally {
        // Остановленный по STOP_AFTER контроллер аренду не освобождает,
        // как процесс, который завис или упал.
        if (!process.env.STOP_AFTER) await release(lease);
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
