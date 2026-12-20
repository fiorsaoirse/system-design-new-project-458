// Генератор нагрузки. Создаёт N поездок по долям городов из load/profile.json,
// дожидается подтверждения и завершает поездку, освобождая водителя.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { api } from "./api.ts";

const profile = JSON.parse(readFileSync(new URL("../../load/profile.json", import.meta.url), "utf8"));
const total = Number(process.env.N ?? 100);
const concurrency = Number(process.env.CONCURRENCY ?? 8);
const shares = Object.entries(profile.cities as Record<string, number>);
// Детерминированное распределение: город i получает округлённую долю от N.
const plan: number[] = [];
for (const [city, share] of shares)
  for (let i = 0; i < Math.round(total * share); i += 1) plan.push(Number(city));
const order = plan.map((_, i) => plan[(i * 7919) % plan.length]);
const result: Record<string, { created: number; failed: number }> = {};
for (const [city] of shares) result[city] = { created: 0, failed: 0 };
const started = performance.now();

async function one(city: number): Promise<void> {
  const drivers = profile.drivers[city];
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const driver = 1 + Math.floor(Math.random() * drivers);
    const info = await api(`/cities/${city}/drivers/${driver}`);
    if (info.status !== 200 || info.data.busy) continue;
    const id = randomUUID();
    const created = await api(
      `/cities/${city}/bookings`,
      "POST",
      { driver, driver_version: info.data.version, amount: 500 + (attempt % 7) * 100 },
      { "idempotency-key": id },
    );
    if (created.status !== 200) continue;
    result[city].created += 1;
    for (let wait = 0; wait < 100; wait += 1) {
      const current = await api(`/cities/${city}/bookings/${id}`);
      if (current.data.state === "confirmed") {
        await api(`/cities/${city}/bookings/${id}/complete`, "POST", {});
        return;
      }
      if (current.status !== 200 || current.data.state !== "reserving") return;
      await delay(100);
    }
    return;
  }
  result[city].failed += 1;
}

let next = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < order.length) {
      const city = order[next];
      next += 1;
      try {
        await one(city);
      } catch {
        result[city].failed += 1;
      }
    }
  }),
);
console.log(
  JSON.stringify({ seconds: Math.round((performance.now() - started) / 100) / 10, cities: result }, null, 2),
);
