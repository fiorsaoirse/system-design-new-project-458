// Записи по узлам и городам за последние MINUTES минут и доля каждого узла.
import { readFileSync } from "node:fs";
import { nodes } from "../common.ts";
import { api } from "./api.ts";

const profile = JSON.parse(readFileSync(new URL("../../load/profile.json", import.meta.url), "utf8"));
const minutes = Number(process.env.MINUTES ?? 5);
const rows: { node: string; city: number; active: boolean; recent: number; total: number }[] = [];
for (const [node, url] of Object.entries(nodes)) {
  const result = await api(`/stats?minutes=${minutes}`, "GET", undefined, {}, url);
  for (const city of result.data.cities) if (city.active) rows.push({ node, ...city });
}
const recent = rows.reduce((sum, row) => sum + row.recent, 0);
console.log(`Поездки за ${minutes} мин по активным городам узлов`);
console.log("node    city  recent  total");
for (const row of rows)
  console.log(`${row.node}  ${String(row.city).padStart(4)}  ${String(row.recent).padStart(6)}  ${String(row.total).padStart(5)}`);
for (const node of Object.keys(nodes)) {
  const share = recent ? rows.filter((r) => r.node === node).reduce((s, r) => s + r.recent, 0) / recent : 0;
  const peak = Math.round(share * profile.peakWritesPerSecond);
  console.log(
    `${node}: доля записи ${share.toFixed(2)}, в пик ${peak} из ${profile.nodeWriteLimitPerSecond} записей в секунду`,
  );
}
