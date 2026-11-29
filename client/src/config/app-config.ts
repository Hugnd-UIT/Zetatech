import packageJson from "../../package.json";

import { t } from "@/i18n";

const year = new Date().getFullYear();

export const APP_CONFIG = {
  name: "ZETATECH",
  version: packageJson.version,
  copyright: `© ${year}, ZETATECH.`,
  meta: {
    title: t("ZETATECH — Autonomous Penetration Testing Console"),
    description: t("Console for the LLM-driven autonomous penetration testing system"),
  },
};
