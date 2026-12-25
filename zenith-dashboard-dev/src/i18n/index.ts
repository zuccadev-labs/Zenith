import { defineTexts } from "@core/i18n/index";
import { en } from "./en";
import { es } from "./es";

export const texts = defineTexts(en, es);
export type TextKey = keyof typeof en;
