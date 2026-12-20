// Сверка владельцев: состояние поездок узлов и резервы платёжного сервиса.
// Отменённой поездке нельзя держать резерв, подтверждённой нужен резерв.
// Узел отдаёт поездки, созданные после его запуска, поэтому повтор опытов
// после make restart сверяется без поездок прежнего прогона.
import { nodes } from "../common.ts";
import { api } from "./api.ts";

const reservations = new Map<string, string>(
  (await api("/reservations/all", "GET", undefined, {}, "http://payments:8080")).data.map(
    (r: { id: string; state: string }) => [r.id, r.state],
  ),
);
let problems = 0;
for (const url of Object.values(nodes)) {
  const bookings = (await api("/bookings", "GET", undefined, {}, url)).data;
  for (const b of bookings) {
    const reservation = reservations.get(`${b.city}-${b.id}`) ?? "absent";
    const wrong =
      (b.state === "cancelled" && reservation === "reserved") ||
      (["confirmed", "completed"].includes(b.state) && reservation !== "reserved") ||
      (b.state === "confirmed" && b.cancel_requested);
    if (wrong) {
      problems += 1;
      console.log(`город ${b.city}, поездка ${b.id}: ${b.state}${b.cancel_requested ? ", отмена запрошена" : ""}, резерв ${reservation}`);
    }
  }
}
console.log(`Расхождений: ${problems}`);
