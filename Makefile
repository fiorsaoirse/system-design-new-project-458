COMPOSE ?= docker compose
EXEC = $(COMPOSE) exec -T

# Цели решения, их зовёт автопроверка.
setup:
	npm ci

lint:
	npx tsc --noEmit

test: lint

# Стенд целиком. Зависимости ставятся в контейнере при поднятых базах.
up:
	$(COMPOSE) up -d --wait coordinator db-a db-b payments-db
	$(COMPOSE) run --rm --no-deps app make setup
	$(COMPOSE) up -d --wait

# Остановка с сохранением данных.
down:
	$(COMPOSE) down --remove-orphans

# Удаление данных стенда, следующий make up начнёт с исходной карты.
reset:
	$(COMPOSE) down -v --remove-orphans

# Сервисы читают config/system.json при запуске.
restart:
	$(COMPOSE) up -d --wait --force-recreate app node-a node-b payments worker

# Нагрузка по долям городов из load/profile.json: make traffic N=200
traffic:
	$(EXEC) -e N=$(or $(N),100) app node src/tools/traffic.ts

# Записи по узлам за последние минуты: make stats MINUTES=5
stats:
	$(EXEC) -e MINUTES=$(or $(MINUTES),5) app node src/tools/stats.ts

# Карта размещения и переносы.
placements:
	$(COMPOSE) exec -T coordinator psql -U postgres -d taxi -c 'TABLE placements' -c 'SELECT id, city, source, target, stage, round(extract(epoch FROM opened_at - frozen_at) * 1000) AS frozen_ms FROM transfers ORDER BY started_at' -c 'SELECT generation, owner, expires_at > now() AS held FROM controller'

# Перенос города: make transfer CITY=3 TARGET=node-b [STOP_AFTER=frozen] [LEASE_MS=5000]
transfer:
	$(EXEC) -e STOP_AFTER=$(STOP_AFTER) $(if $(LEASE_MS),-e LEASE_MS=$(LEASE_MS)) app node src/transfer.ts start $(CITY) $(TARGET)

# Продолжение сохранённого переноса новым контроллером: make resume ID=<uuid>
resume:
	$(EXEC) $(if $(LEASE_MS),-e LEASE_MS=$(LEASE_MS)) app node src/transfer.ts resume $(ID)

# Поздняя установка снимка от прежнего контроллера: make replay-install ID=<uuid> GENERATION=3
replay-install:
	$(EXEC) app node src/transfer.ts replay-install $(ID) $(GENERATION)

# Привести карту к config/placement.json.
rebalance:
	$(EXEC) app node src/transfer.ts rebalance

# Поездка водителя DRIVER или первого свободного: make book CITY=1 [DRIVER=5]
book:
	$(EXEC) app node src/tools/booking.ts book $(CITY) $(DRIVER)

# Поездка и её резерв: make show CITY=1 ID=<uuid>
show:
	$(EXEC) app node src/tools/booking.ts show $(CITY) $(ID)

cancel:
	$(EXEC) app node src/tools/booking.ts cancel $(CITY) $(ID)

# Ответ резерва, пришедший после отмены: make late-reserve CITY=1 ID=<uuid>
late-reserve:
	$(EXEC) app node src/tools/booking.ts late-reserve $(CITY) $(ID)

# Отказ платёжного сервиса: make payments-fault ACTION=reserve MODE=unavailable|delay|healthy [MS=1500]
payments-fault:
	$(EXEC) app node src/tools/booking.ts fault $(or $(ACTION),reserve) $(or $(MODE),healthy) $(or $(MS),1500)

# Сверка поездок, созданных после последнего запуска узлов, с резервами.
reconcile:
	$(EXEC) app node src/tools/reconcile.ts

psql-a psql-b:
	$(COMPOSE) exec db-$(subst psql-,,$@) psql -U postgres -d taxi

.PHONY: setup lint test up down reset restart traffic stats placements transfer resume replay-install rebalance book show cancel late-reserve payments-fault reconcile psql-a psql-b
