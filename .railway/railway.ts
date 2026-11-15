import { defineRailway, github, preserve, project, service } from "railway/iac";

// Настройки сервиса `sisheng` на Railway. Заменяют railway.toml: такие файлы Railway перестаёт читать 01.12.2026.
// При деплое Railway этот файл не читает. После правки: `npm install` в папке .railway, затем из корня проекта
// `railway config plan` (посмотреть изменения) и `railway config apply` (применить).
// Файл управляет только сервисом `sisheng`. Переменная, которой нет в `env`, при apply удаляется:
// добавив переменную в Railway, допишите её сюда как `preserve()`.
export const partial = "sisheng";

export default defineRailway(() => {
  const app = service("sisheng", {
    source: github("kikanbig/sisheng", { checkSuites: false }),
    build: { builder: "NIXPACKS", buildCommand: "npm run build" },
    start: "node server/index.js",
    healthcheck: "/api/health",
    healthcheckTimeout: 30,
    // Перезапуск при падении (ON_FAILURE) — поведение Railway по умолчанию, здесь только число попыток.
    deploy: { restartPolicyMaxRetries: 5 },
    replicas: { "europe-west4-drams3a": 1 },
    env: { ANYMODEL_API_KEY: preserve(), ANYMODEL_MODEL: preserve() },
  });

  return project("sisheng", {
    resources: [app],
  });
});
