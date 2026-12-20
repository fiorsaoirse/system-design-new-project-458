// Разовые операции опытов: make book, cancel, show, late-reserve, fault.
import { randomUUID } from "node:crypto";
import { nodes } from "../common.ts";
import { api } from "./api.ts";

const [command, ...args] = process.argv.slice(2);
const print = (result: { status: number; data: unknown }) =>
  console.log(result.status, JSON.stringify(result.data, null, 2));

if (command === "book") {
  const [city, given] = args.map(Number);
  // Без DRIVER берётся первый свободный водитель города.
  let driver = given || 1;
  let info = await api(`/cities/${city}/drivers/${driver}`);
  while (!given && info.status === 200 && info.data.busy) {
    driver += 1;
    info = await api(`/cities/${city}/drivers/${driver}`);
  }
  if (info.status !== 200) print(info);
  else
    print(
      await api(
        `/cities/${city}/bookings`,
        "POST",
        { driver, driver_version: info.data.version, amount: 900 },
        { "idempotency-key": randomUUID() },
      ),
    );
} else if (command === "show") {
  const [city, id] = args;
  print(await api(`/cities/${city}/bookings/${id}`));
  print(await api(`/reservations/${city}-${id}`, "GET", undefined, {}, "http://payments:8080"));
} else if (command === "cancel") {
  const [city, id] = args;
  print(await api(`/cities/${city}/bookings/${id}/cancel`, "POST", {}));
} else if (command === "late-reserve") {
  // Доставляет владельцу поездки ответ резерва, который пришёл после отмены.
  const [city, id] = args;
  const placement = (await api(`/placements/${city}`)).data;
  print(
    await api(
      `/cities/${city}/bookings/${id}/result`,
      "POST",
      { action: "reserve", payment_state: "reserved" },
      { "x-route-version": String(placement.version) },
      nodes[placement.node],
    ),
  );
} else if (command === "fault") {
  const [action, mode, ms] = args;
  print(
    await api(
      "/admin/fault",
      "POST",
      { action, delay_ms: mode === "delay" ? Number(ms ?? 1500) : 0, unavailable: mode === "unavailable" },
      {},
      "http://payments:8080",
    ),
  );
} else {
  console.error("usage: booking.ts book|show|cancel|late-reserve|fault ...");
  process.exitCode = 1;
}
