/**
 * Backoffice message modules. Each module owns messages/bo/<module>/<locale>.json and is
 * exposed to components as the `bo.<module>` namespace, e.g. useTranslations('bo.sales').
 * Add a module here AND create its four locale files (stubs are `{}`).
 */
export const BO_MODULES = ["common","dashboard","accounting","sales","pos","inventory","purchases","crm","marketing","portal","work","support","kb","hr","payroll","settings","logs","platform"] as const;
export type BoModule = (typeof BO_MODULES)[number];
