import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncNotes, searchNotes, closeIndexConnections } from "./src/store";

// Synthetic, public-safe fixtures. Each query has one relevant document.
const cases = [
    ["Напоминания", "За три дня до окончания подписки бот отправляет дату истечения и кнопку продления.", "Как напомнить клиенту, что скоро закончится оплаченный период?", "Когда приходит кнопка продления?", "За сколько дней до истечения отправляют уведомление?"],
    ["Аналитика", "Дашборд daily-report в Grafana сводит выручку, количество клиентов и трафик за день.", "Где смотреть ежедневную выручку?", "Какой дашборд объединяет доход и расход трафика?", "daily-report Grafana"],
    ["Состояние узлов", "В панели nodes отображаются доступность серверов и статус online или offline.", "Какие серверы сейчас недоступны?", "Где проверить статус узлов?", "nodes offline"],
    ["Объём данных", "Отчёт bandwidth-stats/nodes группирует трафик по нодам и датам.", "Где найти трафик по нодам?", "Какой сервер передал больше всего данных вчера?", "bandwidth-stats/nodes"],
    ["Оплата", "Для автоматического списания необходима сохранённая банковская карта клиента.", "Что требуется для автоплатежа?", "Когда возможно автоматическое списание?", "Нужна ли сохранённая карта?"],
    ["Конверсия", "Отчёт по бесплатному тарифу показывает долю перешедших на платный план после пробного периода.", "Сколько людей оплатили доступ после теста?", "Как измерить конверсию бесплатного тарифа?", "Доля перешедших на платный план"],
    ["Экспорт метрик", "Сервис shop-exporter запрашивает агрегаты через REST API и передаёт их в Prometheus.", "Как показатели магазина попадают в Prometheus?", "Чем выгружать агрегаты из REST API?", "shop-exporter"],
    ["Партнёры", "Партнёрская панель ограничивает видимость платежей, клиентов и тарифов собственным ботом.", "Что видит партнёр?", "Кто видит только своих клиентов?", "Ограничения партнёрской панели"],
    ["История подписок", "Число активных подписок на конец прошлого дня восстанавливается расчётом по истории платежей.", "Как узнать сколько подписчиков было вчера?", "Есть ли готовый исторический срез активных подписок?", "Расчёт по истории платежей"],
    ["Развёртывание", "Файл docker-compose.yaml описывает контейнеры, переменные окружения и запуск приложения.", "Как запускаются контейнеры?", "Где задать переменные окружения?", "docker-compose.yaml"],
];

const root = fs.mkdtempSync(path.join(os.tmpdir(), "kvasir-quality-"));
process.env.NOTES_EMBED_DB = root;
process.env.NOTES_EMBED_FAKE = "1";
delete process.env.NOTES_RERANK_URL;
delete process.env.NOTES_RERANK_MODEL;
const project = "sample";
const notes = cases.map(([title, body], i) => ({ id: String(i), title, body, project }));
const times: number[] = [];
let hits = 0, reciprocal = 0, gain = 0;
try {
    await syncNotes([...notes, { ...notes[0], id: "other", project: "other" }]);
    for (const [i, [, , ...questions]] of cases.entries()) {
        for (const query of questions) {
            const start = performance.now();
            const result = await searchNotes({ query, scope_keys: [project], k: 10 });
            times.push(performance.now() - start);
            if (result.partial || !result.results.length || result.results.some(row => row.scope !== project)) {
                throw Error(`Incomplete or cross-project results: ${query}`);
            }
            const rank = 1 + result.results.findIndex(row => row.note_id === String(i));
            if (rank > 0) {
                if (rank <= 5) hits++;
                reciprocal += 1 / rank;
                gain += 1 / Math.log2(rank + 1);
            }
            if (rank !== 1) console.log(rank || "miss", query);
        }
    }
    const n = times.length;
    const warm = await syncNotes([...notes, { ...notes[0], id: "other", project: "other" }]);
    if (n !== 30 || warm.chunks !== 0) throw Error("Invalid benchmark or unchanged documents re-embedded");
    console.log({ mode: process.env.NOTES_EMBED_FAKE === "1" ? "fake" : "local", queries: n,
        hitAt5: hits / n, mrrAt10: reciprocal / n, ndcgAt10: gain / n,
        p95ms: times.sort((a, b) => a - b)[Math.ceil(n * 0.95) - 1] });
} finally {
    await closeIndexConnections();
    fs.rmSync(root, { recursive: true, force: true });
}
